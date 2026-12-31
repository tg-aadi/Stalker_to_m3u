import { cacheDeletePrefix, portalCachePrefix } from "./cache";
import {
  deleteKvPortal,
  getPortalCacheKey,
  loadAllPortals,
  parseBool,
  patchKvPortal,
  resolvePortalConfig,
  resolveProxyOptions,
  saveKvPortal,
  toSafePortalSummary,
  verifyApiKey,
} from "./config";
import { renderDashboardHtml } from "./dashboard";
import {
  clearPinnedProxy,
  clearSavedHits,
  deleteSavedHit,
  isIndianProxy,
  listPinnedProxies,
  listSavedHits,
  makeHitId,
  pruneNonIndianHits,
  saveHit,
  saveHits,
  setPinnedProxy,
} from "./hits";
import { createRequestLogger } from "./logger";
import { generateM3U } from "./m3u";
import { fetchThroughProxy, getProxyPool, proxyFetch } from "./proxy";
import {
  analyzePortalFeatures,
  createCatchupStreamCandidates,
  createStreamLink,
  diagnosePortal,
  getChannels,
  getSeriesEpisodes,
  getSession,
  getShortEpg,
  getVodList,
  invalidateSession,
  probePortalViaProxy,
} from "./stalker";
import { CORS_HEADERS, isAllowedUpstreamUrl, proxyMediaStream, withCors } from "./stream";
import {
  handleXtreamGetM3u,
  handleXtreamPlayerApi,
  lookupXtreamCmd,
  lookupXtreamLiveMeta,
  resolveXtreamCredentials,
} from "./xtream";
import type {
  AppEnv,
  PlaylistOptions,
  PortalConfig,
  ProxyNode,
  ProxyProtocol,
  ProxyScanResultItem,
  SavedHit,
  SeriesEpisode,
  VodItem,
} from "./types";

function jsonResponse(body: unknown, status = 200, extraHeaders?: HeadersInit): Response {
  const headers = withCors({ "Content-Type": "application/json; charset=utf-8", ...extraHeaders });
  return new Response(JSON.stringify(body), { status, headers });
}

function parsePlaylistOptions(url: URL, env: AppEnv, type: PlaylistOptions["type"], queryCreds: Record<string, string>): PlaylistOptions {
  const defaultStreamMode = env.DEFAULT_STREAM_MODE === "proxy" ? "proxy" : "redirect";
  const qStreamMode = (url.searchParams.get("stream_mode") || url.searchParams.get("mode") || "").toLowerCase();
  const streamMode: "redirect" | "proxy" =
    qStreamMode === "proxy" ? "proxy" : qStreamMode === "redirect" ? "redirect" : defaultStreamMode;

  const qSort = (url.searchParams.get("sort") || "default").toLowerCase();
  const sort: PlaylistOptions["sort"] =
    qSort === "name_asc" || qSort === "name_desc" || qSort === "group" || qSort === "number" ? qSort : "default";

  const limitRaw = url.searchParams.get("limit");
  const limit = limitRaw ? Math.max(1, Number.parseInt(limitRaw, 10) || 0) : undefined;

  const qProxy = url.searchParams.get("proxy");
  const useProxy = qProxy !== null ? parseBool(qProxy, false) : undefined;

  return {
    type,
    group: url.searchParams.get("group") || undefined,
    excludeGroup: url.searchParams.get("exclude") || undefined,
    search: url.searchParams.get("search") || undefined,
    regex: url.searchParams.get("regex") || undefined,
    sort,
    limit,
    hdOnly: parseBool(url.searchParams.get("hd"), false),
    includeInfo: parseBool(url.searchParams.get("info"), parseBool(env.SHOW_INFO_GROUP, true)),
    userAgent: url.searchParams.get("ua") || undefined,
    streamMode,
    useProxy,
    proxyCountry: url.searchParams.get("proxy_country")?.toUpperCase() || undefined,
    portalId: url.searchParams.get("portal") || undefined,
    apiKey: url.searchParams.get("key") || url.searchParams.get("apikey") || undefined,
    queryCreds: Object.keys(queryCreds).length > 0 ? queryCreds : undefined,
  };
}

function getPassthroughParams(url: URL): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ["portal", "key", "proxy", "strict_proxy", "proxy_country", "proxy_protocol", "ua", "host", "mac", "serial", "device_id", "device_id_2", "stb_type", "protocol"]) {
    const val = url.searchParams.get(key);
    if (val) out[key] = val;
  }
  return out;
}

async function resolveSessionWithRetry(
  env: AppEnv,
  ctx: ExecutionContext,
  portal: PortalConfig,
  portalKey: string,
  proxyOpts: ReturnType<typeof resolveProxyOptions>,
  forceRefresh: boolean,
  logger: ReturnType<typeof createRequestLogger>
) {
  return getSession(env, ctx, portal, portalKey, proxyOpts, forceRefresh, logger);
}

function isAuthFailureError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /authorization failed|access denied|HTTP\s+(401|403)|invalid token|expired|non-json body:\s*$/i.test(msg);
}

async function runWithFreshSession<T>(
  env: AppEnv,
  ctx: ExecutionContext,
  portal: PortalConfig,
  portalKey: string,
  proxyOpts: ReturnType<typeof resolveProxyOptions>,
  forceRefresh: boolean,
  logger: ReturnType<typeof createRequestLogger>,
  fn: (session: Awaited<ReturnType<typeof getSession>>) => Promise<T>
): Promise<{ session: Awaited<ReturnType<typeof getSession>>; result: T }> {
  let session = await resolveSessionWithRetry(env, ctx, portal, portalKey, proxyOpts, forceRefresh, logger);
  try {
    const result = await fn(session);
    return { session, result };
  } catch (err) {
    if (!forceRefresh && session.cached && isAuthFailureError(err)) {
      logger.warn("cached_session_rejected_retrying_fresh", {
        portalId: portal.id,
        error: err instanceof Error ? err.message : String(err),
      });
      await invalidateSession(env, portalKey);
      session = await resolveSessionWithRetry(env, ctx, portal, portalKey, proxyOpts, true, logger);
      const result = await fn(session);
      return { session, result };
    }
    throw err;
  }
}

function getPortalRefererHeader(portal: PortalConfig): string {
  return portal.apiPath && !portal.apiPath.startsWith("/stalker_portal/")
    ? `${portal.protocol}://${portal.host}/c/`
    : `${portal.protocol}://${portal.host}/stalker_portal/c/`;
}

async function handleVodOrLiveStream(
  request: Request,
  env: AppEnv,
  ctx: ExecutionContext,
  url: URL,
  portal: PortalConfig,
  portalKey: string,
  logger: ReturnType<typeof createRequestLogger>,
  opts: { kind: "itv" | "vod" | "series"; idOrCmd: string; episode?: number }
): Promise<Response> {
  const proxyOpts = resolveProxyOptions(env, url, portal);
  const customUa = url.searchParams.get("ua") || portal.userAgent;
  const modeParam = (url.searchParams.get("mode") || url.searchParams.get("stream_mode") || "").toLowerCase();
  const streamMode = modeParam === "proxy" ? "proxy" : modeParam === "redirect" ? "redirect" : env.DEFAULT_STREAM_MODE === "proxy" ? "proxy" : "redirect";

  let session = await resolveSessionWithRetry(env, ctx, portal, portalKey, proxyOpts, false, logger);
  let streamUrl = "";
  let lastLinkErr = "";
  const linkOpts = { type: opts.kind, idOrCmd: opts.idOrCmd, episode: opts.episode };
  try {
    streamUrl = await createStreamLink(env, ctx, portal, session.token, proxyOpts, linkOpts, logger);
  } catch (err) {
    lastLinkErr = err instanceof Error ? err.message : String(err);
    logger.warn("create_link_retry_after_refresh", { error: lastLinkErr });
  }

  // Retry once with a fresh token if cached session expired or returned empty body/URL
  if (!streamUrl && session.cached) {
    await invalidateSession(env, portalKey);
    session = await resolveSessionWithRetry(env, ctx, portal, portalKey, proxyOpts, true, logger);
    try {
      streamUrl = await createStreamLink(env, ctx, portal, session.token, proxyOpts, linkOpts, logger);
    } catch (err) {
      lastLinkErr = err instanceof Error ? err.message : String(err);
    }
  }

  if (!streamUrl) {
    return jsonResponse(
      { error: lastLinkErr || "No stream URL returned by portal" },
      502
    );
  }

  let parsedStreamUrl: URL;
  try {
    parsedStreamUrl = new URL(streamUrl);
  } catch {
    return jsonResponse({ error: `Invalid stream URL returned by portal: ${streamUrl.slice(0, 120)}` }, 502);
  }
  if (parsedStreamUrl.origin === url.origin) {
    return jsonResponse(
      { error: `Portal returned a self-referencing stream URL (${parsedStreamUrl.pathname}); refusing redirect loop` },
      502
    );
  }

  if (streamMode === "proxy") {
    return proxyMediaStream(env, ctx, request, streamUrl, {
      userAgent: customUa,
      referer: getPortalRefererHeader(portal),
      proxyOpts,
      passthroughParams: getPassthroughParams(url),
      logger,
    });
  }

  return new Response(null, {
    status: 302,
    headers: withCors({
      Location: streamUrl,
      "X-Used-Proxy": session.usedProxy || "DIRECT",
    }),
  });
}

function parseCatchupStartSeconds(raw: string | null | undefined): number {
  if (!raw) return 0;
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    const num = Number.parseInt(trimmed, 10);
    return num > 1e11 ? Math.floor(num / 1000) : num;
  }
  // Xtream format: YYYY-MM-DD:HH-mm or YYYY-MM-DD HH:mm:ss
  const m = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[:T\s](\d{2})[-:](\d{2})(?:[-:](\d{2}))?$/);
  if (m) {
    const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] || "00"}Z`;
    const ms = Date.parse(iso);
    if (Number.isFinite(ms)) return Math.floor(ms / 1000);
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : 0;
}

async function handleCatchupStream(
  request: Request,
  env: AppEnv,
  ctx: ExecutionContext,
  url: URL,
  portal: PortalConfig,
  portalKey: string,
  logger: ReturnType<typeof createRequestLogger>,
  opts: { idOrCmd: string; utc: number; lutc?: number; duration?: number; epgId?: string; chId?: string }
): Promise<Response> {
  const proxyOpts = resolveProxyOptions(env, url, portal);
  const customUa = url.searchParams.get("ua") || portal.userAgent;
  const modeParam = (url.searchParams.get("mode") || url.searchParams.get("stream_mode") || "").toLowerCase();
  const streamMode = modeParam === "proxy" ? "proxy" : modeParam === "redirect" ? "redirect" : env.DEFAULT_STREAM_MODE === "proxy" ? "proxy" : "redirect";
  const referer = getPortalRefererHeader(portal);

  let session = await resolveSessionWithRetry(env, ctx, portal, portalKey, proxyOpts, false, logger);

  // Fast path: use ?ch_id= directly to avoid downloading 10k-15k channels on every catchup click
  let resolvedIdOrCmd = opts.idOrCmd;
  let resolvedChannelId = opts.chId || "";
  if (!resolvedChannelId || (!opts.epgId && !resolvedIdOrCmd.includes("://"))) {
    try {
      const bundle = await getChannels(env, ctx, portal, portalKey, session.token, proxyOpts, false, logger);
      const chMatch = bundle.channels.find(
        (c) => (resolvedChannelId && c.id === resolvedChannelId) || c.streamId === opts.idOrCmd || c.id === opts.idOrCmd
      );
      if (chMatch) {
        resolvedChannelId = chMatch.id;
        if (chMatch.cmd) resolvedIdOrCmd = chMatch.cmd;
      }
    } catch {
      // Non-fatal: proceed with provided IDs
    }
  }
  if (!resolvedChannelId) resolvedChannelId = opts.idOrCmd;

  let candidates: string[] = [];
  let lastLinkErr = "";
  const catchupOpts = {
    ...opts,
    idOrCmd: resolvedIdOrCmd,
    channelId: resolvedChannelId,
    portalKey,
    skipLiveFallback: streamMode !== "proxy",
  };
  try {
    candidates = await createCatchupStreamCandidates(env, ctx, portal, session.token, proxyOpts, catchupOpts, logger);
  } catch (err) {
    lastLinkErr = err instanceof Error ? err.message : String(err);
    logger.warn("catchup_link_retry_after_refresh", { error: lastLinkErr });
  }

  if (candidates.length === 0 && session.cached) {
    await invalidateSession(env, portalKey);
    session = await resolveSessionWithRetry(env, ctx, portal, portalKey, proxyOpts, true, logger);
    try {
      candidates = await createCatchupStreamCandidates(env, ctx, portal, session.token, proxyOpts, catchupOpts, logger);
    } catch (err) {
      lastLinkErr = err instanceof Error ? err.message : String(err);
    }
  }

  const validCandidates = candidates.filter((u) => {
    try {
      const parsed = new URL(u);
      return parsed.origin !== url.origin;
    } catch {
      return false;
    }
  });

  if (validCandidates.length === 0) {
    return jsonResponse({ error: lastLinkErr || "No catchup stream URL returned by portal" }, 502);
  }

  if (streamMode === "proxy") {
    let lastResp: Response | null = null;
    for (const candidateUrl of validCandidates.slice(0, 4)) {
      const resp = await proxyMediaStream(env, ctx, request, candidateUrl, {
        userAgent: customUa,
        referer,
        proxyOpts,
        passthroughParams: getPassthroughParams(url),
        logger,
      });
      if (resp.ok || resp.status === 206) {
        const ct = (resp.headers.get("Content-Type") || "").toLowerCase();
        // Skip HTTP 200 HTML error pages so fallback candidates can run
        if (!ct.includes("text/html")) {
          return resp;
        }
      }
      logger.warn("catchup_proxy_candidate_failed", { status: resp.status, url: candidateUrl.slice(0, 120) });
      if (lastResp) {
        try { await lastResp.body?.cancel(); } catch {}
      }
      lastResp = resp;
    }
    if (lastResp) return lastResp;
  }

  // Redirect mode: return 302 immediately for authoritative tv_archive URLs (e.g. contains ch_id=/real_id=/archive-/play_token=).
  // Probing via Cloudflare Workers causes timeouts when upstreams block CF IPs or require the player's IP.
  let redirectTarget = validCandidates[0];
  const looksAuthoritative = /\/archive-|\/timeshift\/|real_id=|play_token=/i.test(redirectTarget);
  if (!looksAuthoritative && validCandidates.length > 1 && proxyOpts.mode !== "proxy_only") {
    for (const candidateUrl of validCandidates.slice(0, 2)) {
      try {
        const probeRes = await proxyFetch(
          env,
          ctx,
          candidateUrl,
          {
            method: "GET",
            headers: {
              "User-Agent": customUa,
              Range: "bytes=0-1",
            },
            redirect: "follow",
            signal: AbortSignal.timeout(2500),
          },
          { ...proxyOpts, mode: "direct_only", enabled: false, fallbackDirect: false },
          logger
        );
        try { await probeRes.response.body?.cancel(); } catch {}
        if (probeRes.response.ok || probeRes.response.status === 206) {
          redirectTarget = candidateUrl;
          break;
        }
      } catch {
        // Try next candidate
      }
    }
  }

  return new Response(null, {
    status: 302,
    headers: withCors({
      Location: redirectTarget,
      "X-Used-Proxy": session.usedProxy || "DIRECT",
    }),
  });
}

async function handleRequest(request: Request, env: AppEnv, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const requestId = crypto.randomUUID().slice(0, 8);
  const logger = createRequestLogger(requestId);

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  logger.info("request_received", { method: request.method, path });

  // Public futuristic web dashboard at /
  if ((path === "/" || path === "/index.html") && (request.method === "GET" || request.method === "HEAD")) {
    const html = renderDashboardHtml({
      authRequired: Boolean(env.API_KEY?.trim()),
      defaultStreamMode: env.DEFAULT_STREAM_MODE === "proxy" ? "proxy" : "redirect",
      defaultProxyEnabled: parseBool(env.PROXY_ENABLED, false),
      defaultProxyProtocol: env.PROXY_PROTOCOL || "http",
      defaultProxyCountry: "IN",
      proxyApiUrl: env.PROXY_API_URL || "https://proxylist.geonode.com/api/proxy-list",
      allowQueryCredentials: parseBool(env.ALLOW_QUERY_CREDENTIALS, true),
    });
    return new Response(html, {
      headers: withCors({
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      }),
    });
  }

  // Public health check
  if (path === "/health" || path === "/api/health") {
    return jsonResponse({
      ok: true,
      service: "stalker-to-m3u",
      version: "2.0.0",
      authEnabled: Boolean(env.API_KEY?.trim()),
      kvBound: Boolean(env.STALKER_KV),
      proxyEnabled: parseBool(env.PROXY_ENABLED, false),
      proxyCountry: "IN",
      proxySource: env.PROXY_API_URL || "https://proxylist.geonode.com/api/proxy-list",
      ts: new Date().toISOString(),
    });
  }

  // Placeholder stream for Portal | Info entries
  if (path === "/info.m3u8") {
    return new Response("#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-ENDLIST\n", {
      headers: withCors({ "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8" }),
    });
  }

  // Xtream Codes compatible endpoints (uses username=portalId, password=API_KEY)
  if (path === "/player_api.php") {
    return handleXtreamPlayerApi(request, env, ctx, url, getPortalCacheKey, logger);
  }
  if (path === "/get.php") {
    return handleXtreamGetM3u(request, env, ctx, url, getPortalCacheKey, logger);
  }
  const xtreamStreamMatch = path.match(/^\/(live|movie|series)\/([^/]+)\/([^/]+)\/([^/]+?)(?:\.(ts|m3u8|mp4|mkv|avi))?$/i);
  if (xtreamStreamMatch) {
    const xtType = xtreamStreamMatch[1].toLowerCase() as "live" | "movie" | "series";
    const xtUser = decodeURIComponent(xtreamStreamMatch[2]);
    const xtPass = decodeURIComponent(xtreamStreamMatch[3]);
    const xtId = decodeURIComponent(xtreamStreamMatch[4]);
    const auth = await resolveXtreamCredentials(env, xtUser, xtPass);
    if (!auth.ok) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }
    if (!auth.portal) {
      return jsonResponse({ error: "No Stalker-Portal configured" }, 400);
    }
    const xtPortalKey = await getPortalCacheKey(auth.portal);
    if (xtType === "live") {
      const liveMeta = await lookupXtreamLiveMeta(env, xtPortalKey, xtId);
      return handleVodOrLiveStream(request, env, ctx, url, auth.portal, xtPortalKey, logger, {
        kind: "itv",
        idOrCmd: liveMeta?.cmd || liveMeta?.streamId || xtId,
      });
    }
    if (xtType === "movie") {
      const mapped = await lookupXtreamCmd(env, xtPortalKey, "vod", xtId);
      return handleVodOrLiveStream(request, env, ctx, url, auth.portal, xtPortalKey, logger, {
        kind: "vod",
        idOrCmd: mapped || xtId,
      });
    }
    const rawEp = await lookupXtreamCmd(env, xtPortalKey, "ep", xtId);
    let epCmd = xtId;
    let epNum: number | undefined = undefined;
    if (rawEp) {
      try {
        const parsed = JSON.parse(rawEp) as { cmd?: string; episode?: number };
        if (parsed.cmd) epCmd = parsed.cmd;
        if (parsed.episode) epNum = parsed.episode;
      } catch {
        epCmd = rawEp;
      }
    }
    return handleVodOrLiveStream(request, env, ctx, url, auth.portal, xtPortalKey, logger, {
      kind: "series",
      idOrCmd: epCmd,
      episode: epNum,
    });
  }

  // Xtream catchup/timeshift routes: /timeshift/:user/:pass/:duration/:start/:id.ts and /streaming/timeshift.php
  const xtreamTimeshiftMatch = path.match(/^\/timeshift\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+?)(?:\.(ts|m3u8))?$/i);
  if (xtreamTimeshiftMatch || path === "/streaming/timeshift.php") {
    const xtUser = xtreamTimeshiftMatch ? decodeURIComponent(xtreamTimeshiftMatch[1]) : (url.searchParams.get("username") || "");
    const xtPass = xtreamTimeshiftMatch ? decodeURIComponent(xtreamTimeshiftMatch[2]) : (url.searchParams.get("password") || "");
    const rawDuration = xtreamTimeshiftMatch ? decodeURIComponent(xtreamTimeshiftMatch[3]) : (url.searchParams.get("duration") || "60");
    const rawStart = xtreamTimeshiftMatch ? decodeURIComponent(xtreamTimeshiftMatch[4]) : (url.searchParams.get("start") || "");
    const rawStream = xtreamTimeshiftMatch ? decodeURIComponent(xtreamTimeshiftMatch[5]) : (url.searchParams.get("stream") || "");

    const auth = await resolveXtreamCredentials(env, xtUser, xtPass);
    if (!auth.ok) return jsonResponse({ error: "Unauthorized" }, 401);
    if (!auth.portal) return jsonResponse({ error: "No Stalker-Portal configured" }, 400);

    const xtPortalKey = await getPortalCacheKey(auth.portal);
    const liveMeta = await lookupXtreamLiveMeta(env, xtPortalKey, rawStream);
    const utc = parseCatchupStartSeconds(rawStart) || Math.floor(Date.now() / 1000) - 3600;
    const durationMin = Math.max(1, Number.parseInt(rawDuration, 10) || 60);
    return handleCatchupStream(request, env, ctx, url, auth.portal, xtPortalKey, logger, {
      idOrCmd: liveMeta?.cmd || liveMeta?.streamId || rawStream,
      chId: liveMeta?.id || undefined,
      utc,
      lutc: Math.floor(Date.now() / 1000),
      duration: durationMin * 60,
    });
  }

  // Verify API key for all remaining routes when API_KEY secret is set
  const authorized = await verifyApiKey(request, url, env);
  if (!authorized) {
    return jsonResponse({ error: "Unauthorized: valid API key required (?key= or X-API-Key header)" }, 401);
  }

  // Portal management routes
  if (path === "/api/portals") {
    if (request.method === "GET") {
      const all = await loadAllPortals(env);
      return jsonResponse({
        portals: all.map((entry) => toSafePortalSummary(entry.portal, entry.source)),
      });
    }
    if (request.method === "POST") {
      const body = (await request.json().catch(() => null)) as Partial<PortalConfig> | null;
      if (!body || !body.host || !body.mac) {
        return jsonResponse({ error: "Both host and mac are required" }, 400);
      }
      const saved = await saveKvPortal(env, body);
      return jsonResponse({ ok: true, portal: toSafePortalSummary(saved, "kv") }, 201);
    }
    if (request.method === "PATCH") {
      const body = (await request.json().catch(() => null)) as (Partial<PortalConfig> & { id?: string }) | null;
      const id = body?.id?.trim().toLowerCase() || url.searchParams.get("id")?.trim().toLowerCase();
      if (!id || !body) {
        return jsonResponse({ error: "Portal id and patch fields are required" }, 400);
      }
      const updated = await patchKvPortal(env, id, body);
      if (!updated) {
        return jsonResponse({ error: "KV portal not found (env/default portals must be edited via secrets)" }, 404);
      }
      const portalKey = await getPortalCacheKey(updated);
      await invalidateSession(env, portalKey);
      return jsonResponse({ ok: true, portal: toSafePortalSummary(updated, "kv") });
    }
    if (request.method === "DELETE") {
      const id = url.searchParams.get("id")?.trim().toLowerCase();
      if (!id) return jsonResponse({ error: "Missing portal id" }, 400);
      const removed = await deleteKvPortal(env, id);
      await clearPinnedProxy(env, id);
      return jsonResponse({ ok: removed, id });
    }
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  // Analyze all configured portals (or ?portal=) for Catchup, EPG, VOD & Series capabilities
  if (path === "/api/portals/analyze" && (request.method === "GET" || request.method === "POST")) {
    const all = await loadAllPortals(env);
    const filterId = url.searchParams.get("portal")?.trim().toLowerCase();
    const targets = filterId ? all.filter((e) => e.portal.id === filterId) : all;
    if (targets.length === 0) {
      return jsonResponse({ error: "No matching portals configured", reports: [] }, 404);
    }
    const reports = [];
    for (const entry of targets) {
      const pKey = await getPortalCacheKey(entry.portal);
      const pOpts = resolveProxyOptions(env, url, entry.portal);
      reports.push(await analyzePortalFeatures(env, ctx, entry.portal, pKey, pOpts, logger));
    }
    return jsonResponse({ count: reports.length, reports });
  }

  // Diagnose & auto-fix stubborn portals (tests API paths, UA profiles, GET/POST, autoDeviceIds, get_all_channels vs get_ordered_list)
  if (path === "/api/portals/diagnose" && (request.method === "POST" || request.method === "GET")) {
    const body =
      request.method === "POST"
        ? ((await request.json().catch(() => ({}))) as { portalId?: string; apply?: boolean; proxyMode?: string })
        : {};
    const diagUrl = new URL(url.toString());
    if (body.portalId) diagUrl.searchParams.set("portal", body.portalId);
    if (body.proxyMode === "direct_only") diagUrl.searchParams.set("proxy", "0");
    if (body.proxyMode === "proxy_first") diagUrl.searchParams.set("proxy", "1");

    const resolvedDiag = await resolvePortalConfig(env, diagUrl);
    if (!resolvedDiag.portal) {
      return jsonResponse({ error: "Portal not found" }, 404);
    }
    const diagPortal = resolvedDiag.portal;
    const diagProxyOpts = resolveProxyOptions(env, diagUrl, diagPortal);
    const report = await diagnosePortal(env, ctx, diagPortal, diagProxyOpts, logger);

    let applied = false;
    if (body.apply && report.recommendedPatch && resolvedDiag.source === "kv") {
      const patched = await patchKvPortal(env, diagPortal.id, report.recommendedPatch);
      if (patched) {
        applied = true;
        const pKey = await getPortalCacheKey(patched);
        await cacheDeletePrefix(env, portalCachePrefix(pKey));
      }
    }

    return jsonResponse({
      portal: toSafePortalSummary(diagPortal, resolvedDiag.source || "default"),
      ...report,
      applied,
    });
  }

  // Auto-probe portals through Indian (IN) proxies only, save every working hit,
  // and pin the lowest-latency IN proxy onto each portal (optionally locking proxyMode="proxy_only").
  if (path === "/api/portals/auto-proxy" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as {
      portalId?: string;
      portalIndex?: number;
      offset?: number;
      batchSize?: number;
      timeoutMs?: number;
      protocols?: string[];
      applyPin?: boolean;
      lockProxyOnly?: boolean;
      onlySavedHits?: boolean;
    };

    // Prune any legacy non-IN entries first
    await pruneNonIndianHits(env);

    const allPortals = await loadAllPortals(env);
    if (allPortals.length === 0) {
      return jsonResponse({ error: "No portals configured" }, 400);
    }

    let targetEntry = allPortals[0];
    let portalIndex = 0;
    if (body.portalId?.trim()) {
      const idx = allPortals.findIndex((e) => e.portal.id === body.portalId!.trim().toLowerCase());
      if (idx < 0) return jsonResponse({ error: "Portal not found" }, 404);
      targetEntry = allPortals[idx];
      portalIndex = idx;
    } else {
      portalIndex = Math.max(0, Math.min(allPortals.length - 1, Number(body.portalIndex) || 0));
      targetEntry = allPortals[portalIndex];
    }

    const offset = Math.max(0, Number.parseInt(String(body.offset ?? 0), 10) || 0);
    const batchSize = Math.min(6, Math.max(1, Number.parseInt(String(body.batchSize ?? 5), 10) || 5));
    const timeoutMs = Math.min(9000, Math.max(2000, Number.parseInt(String(body.timeoutMs ?? 5500), 10) || 5500));
    const applyPin = body.applyPin !== false;
    const lockProxyOnly = body.lockProxyOnly !== false;
    const onlySavedHits = Boolean(body.onlySavedHits);

    // Build deduplicated Indian (IN) candidate list: saved IN hits first (fastest first), then Proxifly+Geonode IN pools
    const baseProxyOpts = resolveProxyOptions(env, url, targetEntry.portal);
    const candidates: ProxyNode[] = [];
    const seen = new Set<string>();
    const pushCandidate = (node: ProxyNode) => {
      if ((node.country || "").toUpperCase() !== "IN") return;
      const key = `${node.protocol}://${node.ip}:${node.port}`;
      if (seen.has(key)) return;
      seen.add(key);
      candidates.push({ ...node, country: "IN" });
    };

    const existingHits = await listSavedHits(env);
    for (const h of existingHits) {
      if (h.proxy) pushCandidate(h.proxy);
    }

    if (!onlySavedHits) {
      const requestedProtos = Array.isArray(body.protocols) && body.protocols.length > 0
        ? body.protocols
            .map((p) => String(p).toLowerCase())
            .filter((p): p is ProxyProtocol => p === "http" || p === "https" || p === "socks5" || p === "socks4")
        : (["http", "socks5", "socks4"] as ProxyProtocol[]);
      const poolResults = await Promise.all(
        requestedProtos.map((proto) =>
          getProxyPool(env, ctx, { ...baseProxyOpts, country: "IN", protocol: proto, source: "all" }, false, logger).catch(
            () => ({ proxies: [] as ProxyNode[] })
          )
        )
      );
      const maxLen = poolResults.reduce((m, r) => Math.max(m, r.proxies.length), 0);
      for (let i = 0; i < maxLen; i++) {
        for (const r of poolResults) {
          if (r.proxies[i]) pushCandidate(r.proxies[i]);
        }
      }
    }

    const totalProxies = candidates.length;
    const batch = candidates.slice(offset, offset + batchSize);
    const portal = targetEntry.portal;
    const portalSummary = toSafePortalSummary(portal, targetEntry.source);

    const results = await Promise.all(batch.map((node) => probePortalViaProxy(portal, node, timeoutMs)));
    const hitItems = results.filter((r) => r.hit).sort((a, b) => a.durationMs - b.durationMs);
    const now = Date.now();

    let pinnedProxyLabel: string | null = null;
    let bestHit: { proxy: string; durationMs: number; expires?: string } | null = null;

    if (hitItems.length > 0) {
      const toSave: SavedHit[] = hitItems.map((r) => ({
        id: makeHitId(portal.id, r.proxy.protocol, r.proxy.ip, r.proxy.port),
        mode: "portal",
        portalId: portal.id,
        portalName: portal.name,
        portalHost: portal.host,
        portalProtocol: portal.protocol,
        macMasked: portalSummary.macMasked,
        proxy: { ...r.proxy, country: "IN" },
        status: r.status ?? 200,
        durationMs: r.durationMs,
        tokenReceived: r.tokenReceived,
        serverIp: r.serverIp,
        expires: r.expires,
        tariff: r.tariff,
        maxOnline: r.maxOnline,
        sample: r.sample,
        verifiedAt: now,
      }));
      await saveHits(env, toSave);
      for (const r of hitItems) r.saved = true;

      const fastest = hitItems[0];
      bestHit = {
        proxy: `${fastest.proxy.protocol}://${fastest.proxy.ip}:${fastest.proxy.port} (IN)`,
        durationMs: fastest.durationMs,
        expires: fastest.expires,
      };

      if (applyPin && portal.id !== "query") {
        // Compare against previously recorded fastest verified IN portal hit in KV
        const prevBest = existingHits.find(
          (h) => h.mode === "portal" && h.portalId === portal.id && h.proxy.country === "IN"
        );
        const currentPinned = portal.preferredProxy && portal.preferredProxy.country === "IN" ? portal.preferredProxy : null;
        const shouldReplace =
          !currentPinned ||
          !prevBest ||
          fastest.durationMs <= prevBest.durationMs;

        if (shouldReplace) {
          await setPinnedProxy(env, portal.id, { ...fastest.proxy, country: "IN" });
          pinnedProxyLabel = bestHit.proxy;
          if (lockProxyOnly && targetEntry.source === "kv") {
            await patchKvPortal(env, portal.id, {
              proxyMode: "proxy_only",
              useProxy: true,
              proxyCountry: "IN",
            });
          }
          const pKey = await getPortalCacheKey(portal);
          await invalidateSession(env, pKey);
        }
      }
    }

    const nextOffset = offset + batch.length;
    const portalDone = nextOffset >= totalProxies;
    const allDone = portalDone && portalIndex >= allPortals.length - 1;

    return jsonResponse({
      portal: portalSummary,
      portalIndex,
      totalPortals: allPortals.length,
      totalProxies,
      offset,
      batchSize: batch.length,
      nextOffset,
      portalDone,
      allDone,
      hitsFound: hitItems.length,
      bestHit,
      pinnedProxy: pinnedProxyLabel,
      results,
    });
  }

  // Multi-source Indian (IN) proxy pool inspection & live test routes (Geonode IN + Proxifly IN)
  if (path === "/api/proxies") {
    const proxyOpts = resolveProxyOptions(env, url, null);
    const aliasProto = url.searchParams.get("protocol")?.trim().toLowerCase();
    if (!url.searchParams.has("proxy_protocol") && (aliasProto === "http" || aliasProto === "https" || aliasProto === "socks5" || aliasProto === "socks4")) {
      proxyOpts.protocol = aliasProto;
    }
    // Always enforce Indian (IN) proxies only
    proxyOpts.country = "IN";
    const refresh = parseBool(url.searchParams.get("refresh"), false);
    const pool = await getProxyPool(env, ctx, proxyOpts, refresh, logger);
    return jsonResponse({
      count: pool.proxies.length,
      cached: pool.cached,
      source: proxyOpts.source || "all",
      protocol: proxyOpts.protocol,
      country: "IN",
      sourceUrl: pool.sourceUrl,
      sources: pool.sources,
      proxies: pool.proxies,
    });
  }

  if (path === "/api/proxies/test") {
    const ip = url.searchParams.get("ip")?.trim();
    const port = Number.parseInt(url.searchParams.get("port") || "", 10);
    const protocol = (url.searchParams.get("protocol") || "http").toLowerCase() as ProxyProtocol;
    if (!ip || !Number.isInteger(port) || port <= 0 || port > 65535) {
      return jsonResponse({ error: "Valid ip and port query parameters are required" }, 400);
    }
    const testTarget = url.searchParams.get("target") || "http://httpbin.org/ip";
    if (!isAllowedUpstreamUrl(testTarget)) {
      return jsonResponse({ error: "Target URL is disallowed" }, 400);
    }
    const start = Date.now();
    try {
      const resp = await fetchThroughProxy(
        testTarget,
        { method: "GET", headers: { "User-Agent": "Stalker-to-M3U-ProxyTest/2.0" } },
        {
          id: `${ip}:${port}`,
          ip,
          port,
          protocol,
          protocols: [protocol],
          country: "??",
          city: "",
          anonymityLevel: "unknown",
          latency: 0,
          responseTime: 0,
          speed: 0,
          upTime: 0,
          lastChecked: 0,
        },
        6000
      );
      const snippet = (await resp.text()).slice(0, 200);
      return jsonResponse({
        ok: resp.ok,
        status: resp.status,
        durationMs: Date.now() - start,
        proxy: `${protocol}://${ip}:${port}`,
        sample: snippet,
      });
    } catch (err) {
      return jsonResponse({
        ok: false,
        durationMs: Date.now() - start,
        proxy: `${protocol}://${ip}:${port}`,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Batched proxy scanner: tries proxies in the Geonode pool (up to 6 concurrent per call to stay within Workers limits)
  // and automatically saves every discovered hit (and optionally pins the fastest hit proxy to the portal) in STALKER_KV.
  if (path === "/api/proxies/scan" && (request.method === "POST" || request.method === "GET")) {
    const body =
      request.method === "POST"
        ? ((await request.json().catch(() => ({}))) as Record<string, unknown>)
        : {};

    const offset = Math.max(0, Number.parseInt(String(body.offset ?? url.searchParams.get("offset") ?? "0"), 10) || 0);
    const batchSize = Math.min(6, Math.max(1, Number.parseInt(String(body.batchSize ?? url.searchParams.get("batch_size") ?? "5"), 10) || 5));
    const timeoutMs = Math.min(10000, Math.max(2000, Number.parseInt(String(body.timeoutMs ?? url.searchParams.get("timeout_ms") ?? "5500"), 10) || 5500));
    const saveHitsEnabled = body.saveHits !== undefined ? Boolean(body.saveHits) : parseBool(url.searchParams.get("save"), true);
    const pinFastest = body.pinFastest !== undefined ? Boolean(body.pinFastest) : parseBool(url.searchParams.get("pin"), true);
    const refreshPool = body.refresh !== undefined ? Boolean(body.refresh) : parseBool(url.searchParams.get("refresh"), false);

    // Optional source/protocol/country/minUptime overrides
    const proxyOpts = resolveProxyOptions(env, url, null);
    if (typeof body.source === "string" && body.source.trim()) {
      const s = body.source.trim().toLowerCase();
      if (s === "all" || s === "geonode" || s === "proxifly") {
        proxyOpts.source = s;
      }
    }
    if (typeof body.protocol === "string" && body.protocol.trim()) {
      const p = body.protocol.trim().toLowerCase();
      if (p === "http" || p === "https" || p === "socks5" || p === "socks4") {
        proxyOpts.protocol = p;
      }
    }
    // Enforce Indian (IN) proxies only
    proxyOpts.country = "IN";
    if (body.minUptime !== undefined) {
      proxyOpts.minUptime = Math.max(0, Number(body.minUptime) || 0);
    }

    // Resolve portal if scanning in portal mode
    const scanUrl = new URL(url.toString());
    if (typeof body.portalId === "string" && body.portalId.trim()) {
      scanUrl.searchParams.set("portal", body.portalId.trim());
    }
    if (typeof body.host === "string" && body.host.trim() && typeof body.mac === "string" && body.mac.trim()) {
      scanUrl.searchParams.set("host", body.host.trim());
      scanUrl.searchParams.set("mac", body.mac.trim());
      if (typeof body.serial === "string") scanUrl.searchParams.set("serial", body.serial.trim());
    }

    const requestedMode = String(body.mode ?? url.searchParams.get("mode") ?? "auto").toLowerCase();
    const resolvedForScan = await resolvePortalConfig(env, scanUrl);
    const portal = requestedMode === "connectivity" ? null : resolvedForScan.portal;
    const scanMode: "portal" | "connectivity" = portal ? "portal" : "connectivity";
    const targetUrl = String(body.targetUrl ?? url.searchParams.get("target") ?? "http://httpbin.org/ip").trim();

    if (scanMode === "connectivity" && !isAllowedUpstreamUrl(targetUrl)) {
      return jsonResponse({ error: "Target URL is disallowed" }, 400);
    }

    const pool = await getProxyPool(env, ctx, proxyOpts, refreshPool, logger);
    const total = pool.proxies.length;
    const batch = pool.proxies.slice(offset, offset + batchSize);

    const results: ProxyScanResultItem[] = await Promise.all(
      batch.map(async (node): Promise<ProxyScanResultItem> => {
        if (portal) {
          return probePortalViaProxy(portal, node, timeoutMs);
        }
        const start = Date.now();
        try {
          const resp = await fetchThroughProxy(
            targetUrl,
            { method: "GET", headers: { "User-Agent": "Stalker-to-M3U-ProxyScan/2.0" } },
            node,
            timeoutMs
          );
          const snippet = (await resp.text()).slice(0, 160);
          return {
            proxy: node,
            hit: resp.ok,
            status: resp.status,
            durationMs: Date.now() - start,
            sample: snippet,
            error: resp.ok ? undefined : `HTTP ${resp.status}`,
          };
        } catch (err) {
          return {
            proxy: node,
            hit: false,
            durationMs: Date.now() - start,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      })
    );

    const hitItems = results.filter((r) => r.hit);
    const now = Date.now();
    const portalKey = portal ? portal.id : "connectivity";
    const portalSummary = portal ? toSafePortalSummary(portal, resolvedForScan.source || "default") : null;

    let savedHitsCount = 0;
    let pinnedProxyLabel: string | null = null;

    if (saveHitsEnabled && hitItems.length > 0) {
      const toSave: SavedHit[] = hitItems.map((r) => ({
        id: makeHitId(portalKey, r.proxy.protocol, r.proxy.ip, r.proxy.port),
        mode: scanMode,
        portalId: portalKey,
        portalName: portal ? portal.name : "Connectivity Check",
        portalHost: portal ? portal.host : new URL(targetUrl).host,
        portalProtocol: portal?.protocol,
        macMasked: portalSummary?.macMasked,
        targetUrl: scanMode === "connectivity" ? targetUrl : undefined,
        proxy: r.proxy,
        status: r.status ?? 200,
        durationMs: r.durationMs,
        tokenReceived: r.tokenReceived,
        serverIp: r.serverIp,
        expires: r.expires,
        tariff: r.tariff,
        maxOnline: r.maxOnline,
        sample: r.sample,
        verifiedAt: now,
      }));
      await saveHits(env, toSave);
      savedHitsCount = toSave.length;
      for (const r of hitItems) r.saved = true;

      // Pin the fastest hit in this batch if the portal doesn't already have a faster pinned proxy
      if (pinFastest && portal && portal.id !== "query") {
        const fastest = [...hitItems].sort((a, b) => a.durationMs - b.durationMs)[0];
        if (fastest) {
          await setPinnedProxy(env, portal.id, fastest.proxy);
          pinnedProxyLabel = `${fastest.proxy.protocol}://${fastest.proxy.ip}:${fastest.proxy.port} (${fastest.proxy.country})`;
        }
      }
    }

    const nextOffset = offset + batch.length;
    const done = nextOffset >= total;
    return jsonResponse({
      mode: scanMode,
      portal: portalSummary,
      targetUrl: scanMode === "connectivity" ? targetUrl : undefined,
      source: proxyOpts.source || "all",
      protocol: proxyOpts.protocol,
      country: proxyOpts.country,
      sourceUrl: pool.sourceUrl,
      sources: pool.sources,
      poolCached: pool.cached,
      total,
      offset,
      batchSize: batch.length,
      nextOffset,
      done,
      hitsFound: hitItems.length,
      savedCount: savedHitsCount,
      pinnedProxy: pinnedProxyLabel,
      results,
    });
  }

  // Saved proxy hits management
  if (path === "/api/hits") {
    if (request.method === "GET") {
      const hits = await listSavedHits(env);
      const pinned = await listPinnedProxies(env);
      const portalFilter = url.searchParams.get("portal")?.trim().toLowerCase();
      const filtered = portalFilter ? hits.filter((h) => h.portalId === portalFilter) : hits;
      return jsonResponse({
        count: filtered.length,
        hits: filtered,
        pinned,
      });
    }
    if (request.method === "POST") {
      const body = (await request.json().catch(() => null)) as Partial<SavedHit> | null;
      if (!body || !body.proxy?.ip || !body.proxy?.port) {
        return jsonResponse({ error: "proxy.ip and proxy.port are required" }, 400);
      }
      if (!isIndianProxy(body.proxy)) {
        return jsonResponse({ error: "Only Indian (IN) proxies are allowed" }, 400);
      }
      const portalId = (body.portalId || "manual").trim().toLowerCase();
      const hit: SavedHit = {
        id: makeHitId(portalId, body.proxy.protocol || "http", body.proxy.ip, body.proxy.port),
        mode: body.mode === "connectivity" ? "connectivity" : "portal",
        portalId,
        portalName: body.portalName || portalId,
        portalHost: body.portalHost || "",
        portalProtocol: body.portalProtocol,
        macMasked: body.macMasked,
        targetUrl: body.targetUrl,
        proxy: { ...body.proxy, country: (body.proxy.country || "IN").toUpperCase() },
        status: Number(body.status) || 200,
        durationMs: Number(body.durationMs) || 0,
        tokenReceived: body.tokenReceived,
        serverIp: body.serverIp,
        expires: body.expires,
        tariff: body.tariff,
        maxOnline: body.maxOnline,
        sample: body.sample,
        verifiedAt: body.verifiedAt || Date.now(),
      };
      const all = await saveHit(env, hit);
      return jsonResponse({ ok: true, hit, count: all.length }, 201);
    }
    if (request.method === "DELETE") {
      if (parseBool(url.searchParams.get("all"), false)) {
        const cleared = await clearSavedHits(env);
        return jsonResponse({ ok: true, deleted: cleared });
      }
      const id = url.searchParams.get("id")?.trim();
      if (!id) return jsonResponse({ error: "Missing ?id= or ?all=1" }, 400);
      const removed = await deleteSavedHit(env, id);
      return jsonResponse({ ok: removed, id });
    }
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  if (path === "/api/hits/prune-non-in" && request.method === "POST") {
    const res = await pruneNonIndianHits(env);
    return jsonResponse({ ok: true, ...res });
  }

  if (path === "/api/hits/pin" && request.method === "POST") {
    const body = (await request.json().catch(() => null)) as { portalId?: string; proxy?: ProxyNode; hitId?: string; lockProxyOnly?: boolean } | null;
    if (!body?.portalId) {
      return jsonResponse({ error: "portalId is required" }, 400);
    }
    let proxy: ProxyNode | undefined = body.proxy;
    if (!proxy && body.hitId) {
      const hits = await listSavedHits(env);
      proxy = hits.find((h) => h.id === body.hitId)?.proxy;
    }
    if (!proxy?.ip || !proxy?.port) {
      return jsonResponse({ error: "Valid proxy or hitId is required" }, 400);
    }
    if (!isIndianProxy(proxy)) {
      return jsonResponse({ error: "Only Indian (IN) proxies can be pinned" }, 400);
    }
    const targetPortalId = body.portalId.trim().toLowerCase();
    await setPinnedProxy(env, targetPortalId, proxy);
    if (body.lockProxyOnly) {
      await patchKvPortal(env, targetPortalId, {
        proxyMode: "proxy_only",
        useProxy: true,
        proxyCountry: "IN",
      });
    }
    return jsonResponse({
      ok: true,
      portalId: targetPortalId,
      pinnedProxy: `${proxy.protocol}://${proxy.ip}:${proxy.port} (${(proxy.country || "IN").toUpperCase()})`,
    });
  }

  if (path === "/api/hits/unpin" && request.method === "POST") {
    const body = (await request.json().catch(() => null)) as { portalId?: string } | null;
    const portalId = body?.portalId?.trim().toLowerCase() || url.searchParams.get("portal")?.trim().toLowerCase();
    if (!portalId) {
      return jsonResponse({ error: "portalId is required" }, 400);
    }
    const removed = await clearPinnedProxy(env, portalId);
    return jsonResponse({ ok: removed, portalId });
  }

  // HLS segment / sub-playlist proxy endpoint
  if (path === "/proxy/segment") {
    const targetUrl = url.searchParams.get("u")?.trim();
    if (!targetUrl) {
      return jsonResponse({ error: "Missing ?u= target URL" }, 400);
    }
    const segResolved = await resolvePortalConfig(env, url).catch(() => ({ portal: null, queryCreds: {}, source: null }));
    const segPortal = segResolved.portal;
    const proxyOpts = resolveProxyOptions(env, url, segPortal);
    const ua = url.searchParams.get("ua") || segPortal?.userAgent || env.DEFAULT_USER_AGENT || "VLC/3.0.20 LibVLC/3.0.20";
    const referer = segPortal ? getPortalRefererHeader(segPortal) : undefined;
    return proxyMediaStream(env, ctx, request, targetUrl, {
      userAgent: ua,
      referer,
      proxyOpts,
      passthroughParams: getPassthroughParams(url),
      logger,
    });
  }

  // Resolve portal credentials for all Stalker-backed routes
  const resolved = await resolvePortalConfig(env, url);
  if (!resolved.portal) {
    return jsonResponse(
      {
        error: "No Stalker-Portal configured. Set STALKER_HOST & STALKER_MAC secrets, add a portal via POST /api/portals, or pass ?host=...&mac=...",
      },
      400
    );
  }
  const portal = resolved.portal;
  const portalKey = await getPortalCacheKey(portal);
  const proxyOpts = resolveProxyOptions(env, url, portal);
  const forceRefresh = parseBool(url.searchParams.get("refresh"), false);

  // Cache purge endpoint (never touches config:*, proxy:hits, or proxy:pinned_portals)
  if (path === "/api/cache/purge" && request.method === "POST") {
    if (parseBool(url.searchParams.get("all"), false)) {
      const d1 = await cacheDeletePrefix(env, "portal:");
      const d2 = await cacheDeletePrefix(env, "proxies:");
      return jsonResponse({ ok: true, deleted: d1 + d2, scope: "cache:all" });
    }
    const prefix = portalCachePrefix(portalKey);
    const deleted = await cacheDeletePrefix(env, prefix);
    return jsonResponse({ ok: true, deleted, scope: prefix });
  }

  // Portal status API
  if (path === "/api/status") {
    const session = await resolveSessionWithRetry(env, ctx, portal, portalKey, proxyOpts, forceRefresh, logger);
    let maxOnline: string | number = "Unknown";
    if (session.profile.storages && typeof session.profile.storages === "object") {
      const first = Object.values(session.profile.storages)[0];
      if (first && first.max_online !== undefined) maxOnline = first.max_online;
    }
    return jsonResponse({
      portal: toSafePortalSummary(portal, resolved.source || "default"),
      profile: {
        ip: session.profile.ip,
        created: session.profile.created,
        login: session.profile.login,
        status: session.profile.status,
      },
      accountInfo: {
        end_date: session.accountInfo.end_date,
        tariff_plan: session.accountInfo.tariff_plan,
      },
      maxOnline,
      cached: session.cached,
      usedProxy: session.usedProxy || null,
      clientIp: request.headers.get("CF-Connecting-IP") || "Unknown",
    });
  }

  // Live channels JSON API
  if (path === "/api/channels") {
    const { session, result: bundle } = await runWithFreshSession(
      env,
      ctx,
      portal,
      portalKey,
      proxyOpts,
      forceRefresh,
      logger,
      (s) => getChannels(env, ctx, portal, portalKey, s.token, proxyOpts, forceRefresh, logger)
    );
    return jsonResponse(
      {
        total: bundle.channels.length,
        cached: bundle.cached,
        usedProxy: session.usedProxy || null,
        genres: bundle.genres,
        channels: bundle.channels,
      },
      200,
      { "X-Cache-Status": bundle.cached ? "HIT" : "MISS" }
    );
  }

  // VOD / Series JSON APIs
  if (path === "/api/vod" || path === "/api/series") {
    const kind: "vod" | "series" = path === "/api/series" ? "series" : "vod";
    const { result: data } = await runWithFreshSession(
      env,
      ctx,
      portal,
      portalKey,
      proxyOpts,
      forceRefresh,
      logger,
      (s) =>
        getVodList(
          env,
          ctx,
          portal,
          portalKey,
          s.token,
          proxyOpts,
          {
            type: kind,
            category: url.searchParams.get("category") || "*",
            page: Number.parseInt(url.searchParams.get("page") || "1", 10) || 1,
            pages: Number.parseInt(url.searchParams.get("pages") || "1", 10) || 1,
            search: url.searchParams.get("search") || "",
            bypass: forceRefresh,
          },
          logger
        )
    );
    return jsonResponse(data, 200, { "X-Cache-Status": data.cached ? "HIT" : "MISS" });
  }

  // Series episodes JSON API
  if (path === "/api/series/episodes") {
    const seriesId = url.searchParams.get("id")?.trim();
    if (!seriesId) return jsonResponse({ error: "Missing ?id= series ID" }, 400);
    const dummySeries: VodItem = {
      id: seriesId,
      name: url.searchParams.get("name") || `Series ${seriesId}`,
      cmd: url.searchParams.get("cmd") || "",
      categoryId: "",
      groupTitle: "Series",
      logo: "",
      isSeries: true,
    };
    const { result: episodes } = await runWithFreshSession(
      env,
      ctx,
      portal,
      portalKey,
      proxyOpts,
      forceRefresh,
      logger,
      (s) => getSeriesEpisodes(env, ctx, portal, s.token, proxyOpts, dummySeries, logger)
    );
    return jsonResponse({ seriesId, count: episodes.length, episodes });
  }

  // Short EPG JSON API
  if (path === "/api/epg") {
    const chId = url.searchParams.get("ch_id")?.trim();
    if (!chId) return jsonResponse({ error: "Missing ?ch_id= channel ID" }, 400);
    const { result: programs } = await runWithFreshSession(
      env,
      ctx,
      portal,
      portalKey,
      proxyOpts,
      false,
      logger,
      (s) => getShortEpg(env, ctx, portal, s.token, proxyOpts, chId, 30, logger, portalKey)
    );
    return jsonResponse({ channelId: chId, count: programs.length, programs });
  }

  // M3U playlist routes: /playlist.m3u8(.m3u), /vod.m3u8(.m3u), /series.m3u8(.m3u), /all.m3u8(.m3u)
  const playlistMatch = path.match(/^\/(playlist|vod|series|all)\.m3u8?$/i);
  if (playlistMatch) {
    const routeKind = playlistMatch[1].toLowerCase();
    const type: PlaylistOptions["type"] =
      routeKind === "vod"
        ? "vod"
        : routeKind === "series"
          ? "series"
          : routeKind === "all"
            ? "all"
            : "live";

    const options = parsePlaylistOptions(url, env, type, resolved.queryCreds);
    const clientIp = request.headers.get("CF-Connecting-IP") || "Unknown";

    const { session, result: playlistData } = await runWithFreshSession(
      env,
      ctx,
      portal,
      portalKey,
      proxyOpts,
      forceRefresh,
      logger,
      async (s) => {
        let channels = undefined;
        let vodItems: VodItem[] | undefined = undefined;
        let episodes: SeriesEpisode[] | undefined = undefined;
        let cached = s.cached;

        if (type === "live" || type === "all") {
          const bundle = await getChannels(env, ctx, portal, portalKey, s.token, proxyOpts, forceRefresh, logger);
          channels = bundle.channels;
          cached = bundle.cached;
        }

        if (type === "vod" || type === "all") {
          const hasExplicitPage = url.searchParams.has("page");
          const vodPage = Number.parseInt(url.searchParams.get("page") || "1", 10) || 1;
          const vodPages = Number.parseInt(url.searchParams.get("pages") || (hasExplicitPage ? "1" : "8"), 10) || 1;
          try {
            const vodRes = await getVodList(
              env,
              ctx,
              portal,
              portalKey,
              s.token,
              proxyOpts,
              {
                type: "vod",
                category: url.searchParams.get("category") || "*",
                page: vodPage,
                pages: type === "all" ? Math.min(5, vodPages) : vodPages,
                search: options.search || "",
                bypass: forceRefresh,
              },
              logger
            );
            vodItems = vodRes.items;
            if (type === "vod") cached = vodRes.cached;
          } catch (err) {
            if (type === "vod") throw err;
            logger.warn("all_playlist_vod_failed", { error: err instanceof Error ? err.message : String(err) });
          }
        }

        if (type === "series" || type === "all") {
          const seriesPage = Number.parseInt(url.searchParams.get("page") || "1", 10) || 1;
          try {
            const seriesRes = await getVodList(
              env,
              ctx,
              portal,
              portalKey,
              s.token,
              proxyOpts,
              { type: "series", category: url.searchParams.get("category") || "*", page: seriesPage, search: options.search || "", bypass: forceRefresh },
              logger
            );
            const maxExpand = type === "series" ? 5 : 2;
            const expandedGroups = await Promise.all(
              seriesRes.items.slice(0, maxExpand).map((item) =>
                getSeriesEpisodes(env, ctx, portal, s.token, proxyOpts, item, logger).catch((err) => {
                  logger.warn("series_expand_failed", { seriesId: item.id, error: err instanceof Error ? err.message : String(err) });
                  return [] as SeriesEpisode[];
                })
              )
            );
            episodes = expandedGroups.flat();
          } catch (err) {
            if (type === "series") throw err;
            logger.warn("all_playlist_series_failed", { error: err instanceof Error ? err.message : String(err) });
          }
        }

        return { channels, vodItems, episodes, cached };
      }
    );
    const { channels, vodItems, episodes, cached } = playlistData;

    const m3u = generateM3U({
      origin: url.origin,
      portal,
      profile: session.profile,
      accountInfo: session.accountInfo,
      clientIp,
      usedProxy: session.usedProxy,
      cached,
      channels,
      vodItems,
      episodes,
      options,
    });

    return new Response(m3u, {
      headers: withCors({
        "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
        "Content-Disposition": `inline; filename="${type}.m3u8"`,
        "X-Cache-Status": cached ? "HIT" : "MISS",
        "X-Used-Proxy": session.usedProxy || "DIRECT",
      }),
    });
  }

  // Catchup / Timeshift stream route: /catchup/:id.m3u8?utc=...&lutc=...&duration=...&epg_id=...
  const catchupMatch = path.match(/^\/catchup\/([^/]+?)(?:\.(m3u8|ts))?$/i);
  if (catchupMatch) {
    const idParam = decodeURIComponent(catchupMatch[1]);
    const utc = parseCatchupStartSeconds(url.searchParams.get("utc") || url.searchParams.get("start")) || Math.floor(Date.now() / 1000) - 3600;
    const lutc = parseCatchupStartSeconds(url.searchParams.get("lutc")) || Math.floor(Date.now() / 1000);
    const duration = Number.parseInt(url.searchParams.get("duration") || "3600", 10) || 3600;
    const epgId = url.searchParams.get("epg_id")?.trim() || undefined;
    const chId = url.searchParams.get("ch_id")?.trim() || undefined;
    return handleCatchupStream(request, env, ctx, url, portal, portalKey, logger, {
      idOrCmd: idParam,
      utc,
      lutc,
      duration,
      epgId,
      chId,
    });
  }

  // VOD & Series stream route: /stream/vod/:id.mp4 or /stream/series/:id.mp4
  const mediaMatch = path.match(/^\/stream\/(vod|series)\/([^/]+?)(?:\.(mp4|mkv|m3u8|ts))?$/i);
  if (mediaMatch) {
    const kind = mediaMatch[1].toLowerCase() as "vod" | "series";
    const idParam = decodeURIComponent(mediaMatch[2]);
    const cmd = url.searchParams.get("cmd") || idParam;
    const episodeRaw = url.searchParams.get("episode");
    const episode = episodeRaw ? Number.parseInt(episodeRaw, 10) || undefined : undefined;
    return handleVodOrLiveStream(request, env, ctx, url, portal, portalKey, logger, {
      kind,
      idOrCmd: cmd,
      episode,
    });
  }

  // Live TV stream route: /:id.m3u8
  const lastPart = path.split("/").pop() || "";
  if (lastPart.endsWith(".m3u8")) {
    const streamId = decodeURIComponent(lastPart.slice(0, -5));
    if (!streamId) {
      return jsonResponse({ error: "Missing channel ID" }, 400);
    }
    return handleVodOrLiveStream(request, env, ctx, url, portal, portalKey, logger, {
      kind: "itv",
      idOrCmd: streamId,
    });
  }

  return jsonResponse({ error: "Not Found", path }, 404);
}

export default {
  async fetch(request: Request, env: AppEnv, ctx: ExecutionContext): Promise<Response> {
    try {
      return await handleRequest(request, env, ctx);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(JSON.stringify({ ts: new Date().toISOString(), level: "error", event: "unhandled_exception", error: message, path: new URL(request.url).pathname }));
      return jsonResponse({ error: message }, 500);
    }
  },
} satisfies ExportedHandler<AppEnv>;

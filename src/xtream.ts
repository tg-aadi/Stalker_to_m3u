import { cacheGetJson, cachePutJson, portalCachePrefix } from "./cache";
import { loadAllPortals, resolveProxyOptions } from "./config";
import { timingSafeEqualStrings } from "./crypto";
import type { RequestLogger } from "./logger";
import { generateM3U } from "./m3u";
import {
  getChannels,
  getSeriesEpisodes,
  getSession,
  getShortEpg,
  getVodCategories,
  getVodList,
  invalidateSession,
} from "./stalker";
import { withCors } from "./stream";
import type { AppEnv, PortalConfig, StalkerSession, VodItem } from "./types";

function xtreamJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: withCors({ "Content-Type": "application/json; charset=utf-8" }),
  });
}

function utf8ToBase64(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function toUnixTimestamp(dateStr?: string): string {
  if (!dateStr) return String(Math.floor(Date.now() / 1000) + 365 * 86400);
  const cleaned = dateStr.replace(/\s*\(.*\)\s*$/, "").trim();
  const dmy = cleaned.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  const parsed = dmy
    ? Date.parse(`${dmy[3]}-${dmy[2]}-${dmy[1]}T23:59:59Z`)
    : Date.parse(cleaned);
  if (Number.isFinite(parsed) && parsed > 0) {
    return String(Math.floor(parsed / 1000));
  }
  return String(Math.floor(Date.now() / 1000) + 365 * 86400);
}

function stableHashId(raw: string): number {
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return ((hash >>> 0) % 2000000000) + 1;
}

function allocateNumericId(raw: string, used: Set<number>, fallbackKey: string): number {
  const digits = raw.replace(/\D+/g, "");
  let candidate = 0;
  if (digits && digits.length <= 9) {
    const n = Number.parseInt(digits, 10);
    if (Number.isFinite(n) && n > 0) candidate = n;
  }
  if (!candidate) {
    candidate = stableHashId(fallbackKey || raw);
  }
  while (used.has(candidate)) {
    candidate = candidate >= 2147483000 ? 1 : candidate + 1;
  }
  used.add(candidate);
  return candidate;
}

function normalizeArchiveDays(rawDuration?: number): number {
  if (!rawDuration || rawDuration <= 0) return 7;
  return rawDuration >= 24 ? Math.max(1, Math.min(30, Math.round(rawDuration / 24))) : Math.min(30, rawDuration);
}

function safeRating5(raw?: string): number {
  if (!raw) return 0;
  const n = Number.parseFloat(String(raw));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(5, Math.round((n / 2) * 10) / 10);
}

function isAuthError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /authorization failed|access denied|HTTP\s+(401|403)|invalid token|expired|non-json body:\s*$/i.test(msg);
}

async function runXtreamWithSession<T>(
  env: AppEnv,
  ctx: ExecutionContext,
  portal: PortalConfig,
  portalKey: string,
  proxyOpts: ReturnType<typeof resolveProxyOptions>,
  logger: RequestLogger,
  fn: (session: StalkerSession) => Promise<T>
): Promise<{ session: StalkerSession; result: T }> {
  let session = await getSession(env, ctx, portal, portalKey, proxyOpts, false, logger);
  try {
    const result = await fn(session);
    return { session, result };
  } catch (err) {
    if (session.cached && isAuthError(err)) {
      logger.warn("xtream_session_rejected_retrying_fresh", {
        portalId: portal.id,
        error: err instanceof Error ? err.message : String(err),
      });
      await invalidateSession(env, portalKey);
      session = await getSession(env, ctx, portal, portalKey, proxyOpts, true, logger);
      const result = await fn(session);
      return { session, result };
    }
    throw err;
  }
}

export interface XtreamLiveMeta {
  id: string;
  streamId: string;
  cmd: string;
}

export async function resolveXtreamCredentials(
  env: AppEnv,
  username: string,
  password: string
): Promise<{ ok: boolean; portal: PortalConfig | null }> {
  const expectedKey = env.API_KEY?.trim();
  if (expectedKey) {
    if (!password || !(await timingSafeEqualStrings(password, expectedKey))) {
      return { ok: false, portal: null };
    }
  }

  const all = await loadAllPortals(env);
  if (all.length === 0) {
    return { ok: true, portal: null };
  }

  const reqUser = username.trim().toLowerCase();
  if (reqUser) {
    const exact = all.find((e) => e.portal.id.toLowerCase() === reqUser);
    if (exact) return { ok: true, portal: exact.portal };
  }
  return { ok: true, portal: all[0].portal };
}

export async function saveXtreamCmdMap(
  env: AppEnv,
  ctx: ExecutionContext | null,
  portalKey: string,
  kind: "live" | "vod" | "series" | "ep",
  entries: Record<string, string>
): Promise<void> {
  const keys = Object.keys(entries);
  if (keys.length === 0) return;
  const key = `${portalCachePrefix(portalKey)}xtream:map:${kind}`;
  const existing = (await cacheGetJson<Record<string, string>>(env, key)) ?? {};
  let changed = false;
  for (const k of keys) {
    if (existing[k] !== entries[k]) {
      changed = true;
      break;
    }
  }
  if (!changed) return;
  const merged = { ...existing, ...entries };
  const write = cachePutJson(env, key, merged, 24 * 60 * 60);
  if (ctx) {
    ctx.waitUntil(write);
  } else {
    await write;
  }
}

export async function lookupXtreamCmd(
  env: AppEnv,
  portalKey: string,
  kind: "live" | "vod" | "series" | "ep",
  id: string
): Promise<string | null> {
  const key = `${portalCachePrefix(portalKey)}xtream:map:${kind}`;
  const map = await cacheGetJson<Record<string, string>>(env, key);
  return map?.[id] || null;
}

export async function lookupXtreamLiveMeta(
  env: AppEnv,
  portalKey: string,
  id: string
): Promise<XtreamLiveMeta | null> {
  const raw = await lookupXtreamCmd(env, portalKey, "live", id);
  if (!raw) return null;
  if (raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw) as Partial<XtreamLiveMeta>;
      if (parsed.id || parsed.streamId || parsed.cmd) {
        return {
          id: String(parsed.id || parsed.streamId || id),
          streamId: String(parsed.streamId || parsed.id || id),
          cmd: String(parsed.cmd || parsed.streamId || parsed.id || id),
        };
      }
    } catch {
      // Fallback to plain string
    }
  }
  const chMatch = raw.match(/\/ch\/([^/?#\s]+)/i);
  const extractedStreamId = chMatch && chMatch[1] ? chMatch[1] : raw.includes("://") ? id : raw;
  return { id, streamId: extractedStreamId, cmd: raw };
}

export async function handleXtreamPlayerApi(
  request: Request,
  env: AppEnv,
  ctx: ExecutionContext,
  url: URL,
  portalKeyFor: (p: PortalConfig) => Promise<string>,
  logger: RequestLogger
): Promise<Response> {
  let username = url.searchParams.get("username") || "";
  let password = url.searchParams.get("password") || "";
  let action = (url.searchParams.get("action") || "").trim();
  let categoryId = (url.searchParams.get("category_id") || "*").trim();
  let vodId = (url.searchParams.get("vod_id") || "").trim();
  let seriesId = (url.searchParams.get("series_id") || "").trim();
  let streamId = (url.searchParams.get("stream_id") || "").trim();
  let limit = Number.parseInt(url.searchParams.get("limit") || "20", 10) || 20;

  if (request.method === "POST") {
    const ct = request.headers.get("Content-Type") || "";
    if (ct.includes("application/x-www-form-urlencoded")) {
      const form = new URLSearchParams(await request.text());
      username = form.get("username") || username;
      password = form.get("password") || password;
      action = (form.get("action") || action).trim();
      categoryId = (form.get("category_id") || categoryId).trim();
      vodId = (form.get("vod_id") || vodId).trim();
      seriesId = (form.get("series_id") || seriesId).trim();
      streamId = (form.get("stream_id") || streamId).trim();
      limit = Number.parseInt(form.get("limit") || String(limit), 10) || limit;
    }
  }

  const auth = await resolveXtreamCredentials(env, username, password);
  if (!auth.ok) {
    return xtreamJson({ user_info: { auth: 0, status: "Disabled" } }, 401);
  }
  if (!auth.portal) {
    return xtreamJson({ error: "No Stalker-Portal configured" }, 400);
  }

  const portal = auth.portal;
  const portalKey = await portalKeyFor(portal);
  const proxyOpts = resolveProxyOptions(env, url, portal);

  if (!action) {
    const session = await getSession(env, ctx, portal, portalKey, proxyOpts, false, logger);
    let maxOnline = "1";
    if (session.profile.storages && typeof session.profile.storages === "object") {
      const first = Object.values(session.profile.storages)[0];
      if (first && first.max_online !== undefined) maxOnline = String(first.max_online);
    }
    const nowSec = Math.floor(Date.now() / 1000);
    return xtreamJson({
      user_info: {
        username: username || portal.id,
        password: password || "ok",
        message: `Connected to ${portal.name}`,
        auth: 1,
        status: "Active",
        exp_date: toUnixTimestamp(session.accountInfo.end_date),
        is_trial: "0",
        active_cons: "0",
        created_at: toUnixTimestamp(session.profile.created),
        max_connections: maxOnline,
        allowed_output_formats: ["m3u8", "ts", "mp4"],
      },
      server_info: {
        url: url.hostname,
        port: url.port || (url.protocol === "https:" ? "443" : "80"),
        https_port: url.protocol === "https:" ? (url.port || "443") : "443",
        server_protocol: url.protocol.replace(":", ""),
        rtmp_port: "80",
        timezone: portal.timezone || "UTC",
        timestamp_now: nowSec,
        time_now: new Date(nowSec * 1000).toISOString().replace("T", " ").slice(0, 19),
        process: true,
      },
    });
  }

  if (action === "get_live_categories") {
    const { result: bundle } = await runXtreamWithSession(env, ctx, portal, portalKey, proxyOpts, logger, (s) =>
      getChannels(env, ctx, portal, portalKey, s.token, proxyOpts, false, logger)
    );
    const cats = bundle.genres
      .filter((g) => String(g.id) !== "*")
      .map((g) => ({
        category_id: String(g.id),
        category_name: g.title || "Other",
        parent_id: 0,
      }));
    return xtreamJson(cats);
  }

  if (action === "get_live_streams") {
    const { result: bundle } = await runXtreamWithSession(env, ctx, portal, portalKey, proxyOpts, logger, (s) =>
      getChannels(env, ctx, portal, portalKey, s.token, proxyOpts, false, logger)
    );
    const filtered = categoryId && categoryId !== "*" && categoryId !== "0"
      ? bundle.channels.filter((c) => c.genreId === categoryId)
      : bundle.channels;
    const liveMap: Record<string, string> = {};
    const usedIds = new Set<number>();
    const streams = filtered.map((ch, idx) => {
      const sid = allocateNumericId(ch.id || ch.streamId, usedIds, `${ch.id}:${ch.streamId}:${idx}`);
      liveMap[String(sid)] = JSON.stringify({ id: ch.id, streamId: ch.streamId, cmd: ch.cmd || ch.streamId });
      return {
        num: Number(ch.number) || idx + 1,
        name: ch.name,
        stream_type: "live",
        stream_id: sid,
        stream_icon: ch.logo || "",
        epg_channel_id: ch.tvgId || ch.id,
        added: "0",
        category_id: ch.genreId || "0",
        custom_sid: "",
        tv_archive: ch.archive ? 1 : 0,
        direct_source: "",
        tv_archive_duration: ch.archive ? normalizeArchiveDays(ch.archiveDuration) : 0,
      };
    });
    await saveXtreamCmdMap(env, ctx, portalKey, "live", liveMap);
    return xtreamJson(streams);
  }

  if (action === "get_vod_categories") {
    const { result: cats } = await runXtreamWithSession(env, ctx, portal, portalKey, proxyOpts, logger, (s) =>
      getVodCategories(env, ctx, portal, portalKey, s.token, proxyOpts, "vod", false, logger).catch(() => [])
    );
    return xtreamJson(
      cats
        .filter((c) => String(c.id) !== "*")
        .map((c) => ({
          category_id: String(c.id),
          category_name: c.title || "VOD",
          parent_id: 0,
        }))
    );
  }

  if (action === "get_vod_streams") {
    const targetCat = categoryId && categoryId !== "0" ? categoryId : "*";
    const { result: vodRes } = await runXtreamWithSession(env, ctx, portal, portalKey, proxyOpts, logger, (s) =>
      getVodList(
        env,
        ctx,
        portal,
        portalKey,
        s.token,
        proxyOpts,
        { type: "vod", category: targetCat, page: 1, pages: 8 },
        logger
      )
    );
    const vodMap: Record<string, string> = {};
    const usedIds = new Set<number>();
    const streams = vodRes.items.map((item, idx) => {
      const sid = allocateNumericId(item.id, usedIds, `vod:${item.id}:${idx}`);
      vodMap[String(sid)] = JSON.stringify({
        id: item.id,
        name: item.name,
        cmd: item.cmd || item.id,
        logo: item.logo || "",
        year: item.year || "",
        description: item.description || "",
        director: item.director || "",
        actors: item.actors || "",
        genres: item.genres || item.groupTitle || "",
        rating: item.rating || "",
        duration: item.duration || "",
        categoryId: item.categoryId || "0",
      });
      return {
        num: idx + 1,
        name: item.year ? `${item.name} (${item.year})` : item.name,
        stream_type: "movie",
        stream_id: sid,
        stream_icon: item.logo || "",
        rating: item.rating || "",
        rating_5based: safeRating5(item.rating),
        added: "0",
        category_id: item.categoryId || "0",
        container_extension: "mp4",
        custom_sid: "",
        direct_source: "",
      };
    });
    await saveXtreamCmdMap(env, ctx, portalKey, "vod", vodMap);
    return xtreamJson(streams);
  }

  if (action === "get_vod_info") {
    const rawMeta = await lookupXtreamCmd(env, portalKey, "vod", vodId);
    let meta: Partial<VodItem> = {};
    if (rawMeta?.startsWith("{")) {
      try {
        meta = JSON.parse(rawMeta) as Partial<VodItem>;
      } catch {
        meta = {};
      }
    }
    if (!meta.name) {
      const { result: vodRes } = await runXtreamWithSession(env, ctx, portal, portalKey, proxyOpts, logger, (s) =>
        getVodList(
          env,
          ctx,
          portal,
          portalKey,
          s.token,
          proxyOpts,
          { type: "vod", category: "*", page: 1, pages: 4 },
          logger
        )
      ).catch(() => ({ result: { items: [] as VodItem[] } }));
      const usedIds = new Set<number>();
      meta =
        vodRes.items.find(
          (it, idx) => String(allocateNumericId(it.id, usedIds, `vod:${it.id}:${idx}`)) === vodId || it.id === vodId
        ) || {};
    }
    return xtreamJson({
      info: {
        movie_image: meta.logo || "",
        name: meta.name || `Movie ${vodId}`,
        releasedate: meta.year || "",
        plot: meta.description || "",
        director: meta.director || "",
        actors: meta.actors || "",
        genre: meta.genres || meta.groupTitle || "",
        rating: meta.rating || "",
        duration: meta.duration || "",
      },
      movie_data: {
        stream_id: Number.parseInt(vodId, 10) || stableHashId(vodId),
        name: meta.name || `Movie ${vodId}`,
        container_extension: "mp4",
        category_id: meta.categoryId || "0",
      },
    });
  }

  if (action === "get_series_categories") {
    const { result: cats } = await runXtreamWithSession(env, ctx, portal, portalKey, proxyOpts, logger, async (s) => {
      let sc = await getVodCategories(env, ctx, portal, portalKey, s.token, proxyOpts, "series", false, logger).catch(() => []);
      if (sc.length === 0) {
        const vodCats = await getVodCategories(env, ctx, portal, portalKey, s.token, proxyOpts, "vod", false, logger).catch(() => []);
        sc = vodCats.filter((c) => /series|show|serial/i.test(String(c.title || "")));
      }
      return sc;
    });
    return xtreamJson(
      cats
        .filter((c) => String(c.id) !== "*")
        .map((c) => ({
          category_id: String(c.id),
          category_name: c.title || "Series",
          parent_id: 0,
        }))
    );
  }

  if (action === "get_series") {
    const targetCat = categoryId && categoryId !== "0" ? categoryId : "*";
    const { result: seriesRes } = await runXtreamWithSession(env, ctx, portal, portalKey, proxyOpts, logger, (s) =>
      getVodList(
        env,
        ctx,
        portal,
        portalKey,
        s.token,
        proxyOpts,
        { type: "series", category: targetCat, page: 1, pages: 6 },
        logger
      )
    );
    const seriesMap: Record<string, string> = {};
    const usedIds = new Set<number>();
    const list = seriesRes.items.map((item, idx) => {
      const sid = allocateNumericId(item.id, usedIds, `series:${item.id}:${idx}`);
      seriesMap[String(sid)] = JSON.stringify({
        id: item.id,
        name: item.name,
        cmd: item.cmd || "",
        logo: item.logo || "",
        description: item.description || "",
        year: item.year || "",
        genres: item.genres || item.groupTitle || "",
      });
      return {
        num: idx + 1,
        name: item.name,
        series_id: sid,
        cover: item.logo || "",
        plot: item.description || "",
        cast: item.actors || "",
        director: item.director || "",
        genre: item.genres || item.groupTitle || "",
        releaseDate: item.year || "",
        last_modified: "0",
        rating: item.rating || "",
        rating_5based: safeRating5(item.rating),
        category_id: item.categoryId || "0",
      };
    });
    await saveXtreamCmdMap(env, ctx, portalKey, "series", seriesMap);
    return xtreamJson(list);
  }

  if (action === "get_series_info") {
    const rawMeta = await lookupXtreamCmd(env, portalKey, "series", seriesId);
    let parsedMeta: { id?: string; name?: string; cmd?: string; logo?: string; description?: string; year?: string; genres?: string } = {};
    if (rawMeta) {
      try {
        parsedMeta = JSON.parse(rawMeta) as typeof parsedMeta;
      } catch {
        parsedMeta = {};
      }
    }
    const dummySeries: VodItem = {
      id: parsedMeta.id || seriesId,
      name: parsedMeta.name || `Series ${seriesId}`,
      cmd: parsedMeta.cmd || "",
      categoryId: "",
      groupTitle: parsedMeta.genres || "Series",
      logo: parsedMeta.logo || "",
      description: parsedMeta.description || "",
      year: parsedMeta.year || "",
      isSeries: true,
    };
    const { result: episodes } = await runXtreamWithSession(env, ctx, portal, portalKey, proxyOpts, logger, (s) =>
      getSeriesEpisodes(env, ctx, portal, s.token, proxyOpts, dummySeries, logger)
    );
    const epMap: Record<string, string> = {};
    const usedEpIds = new Set<number>();
    const grouped: Record<string, Array<Record<string, unknown>>> = {};
    const seasonSet = new Set<number>();

    episodes.forEach((ep, idx) => {
      const sKey = String(ep.seasonNumber || 1);
      seasonSet.add(ep.seasonNumber || 1);
      const eid = String(allocateNumericId("", usedEpIds, `ep:${seriesId}:${sKey}:${ep.seriesNumber}:${ep.id}:${idx}`));
      epMap[eid] = JSON.stringify({ cmd: ep.cmd, episode: ep.seriesNumber });
      if (!grouped[sKey]) grouped[sKey] = [];
      grouped[sKey].push({
        id: eid,
        episode_num: ep.seriesNumber,
        title: ep.name,
        container_extension: "mp4",
        info: { movie_image: ep.logo || dummySeries.logo || "" },
        season: ep.seasonNumber || 1,
      });
    });
    await saveXtreamCmdMap(env, ctx, portalKey, "ep", epMap);

    const seasons = Array.from(seasonSet)
      .sort((a, b) => a - b)
      .map((s) => ({
        season_number: s,
        name: `Season ${s}`,
        episode_count: (grouped[String(s)] || []).length,
      }));

    return xtreamJson({
      seasons,
      info: {
        name: dummySeries.name,
        cover: dummySeries.logo || "",
        plot: dummySeries.description || "",
        genre: dummySeries.groupTitle || "",
        releaseDate: dummySeries.year || "",
      },
      episodes: grouped,
    });
  }

  if (action === "get_short_epg" || action === "get_simple_data_table") {
    const liveMeta = await lookupXtreamLiveMeta(env, portalKey, streamId);
    const chId = liveMeta?.id || streamId;
    const epgSize = action === "get_simple_data_table" ? Math.max(limit, 40) : Math.max(limit, 20);
    const { result: programs } = await runXtreamWithSession(env, ctx, portal, portalKey, proxyOpts, logger, (s) =>
      getShortEpg(env, ctx, portal, s.token, proxyOpts, chId, epgSize, logger, portalKey)
    );
    const nowSec = Math.floor(Date.now() / 1000);
    return xtreamJson({
      epg_listings: programs.map((p, idx) => {
        const startTs = Number(p.start_timestamp || 0);
        const stopTs = Number(p.stop_timestamp || 0);
        const hasArchive =
          p.mark_archive === 1 || p.mark_archive === "1" || (stopTs > 0 && stopTs < nowSec) ? 1 : 0;
        const nowPlaying = startTs > 0 && stopTs > 0 && nowSec >= startTs && nowSec <= stopTs ? 1 : 0;
        return {
          id: p.id || String(idx + 1),
          epg_id: chId,
          title: utf8ToBase64(p.name || "Program"),
          lang: "en",
          start: p.time || "",
          end: p.time_to || "",
          description: utf8ToBase64(p.descr || ""),
          channel_id: chId,
          start_timestamp: String(startTs),
          stop_timestamp: String(stopTs),
          now_playing: nowPlaying,
          has_archive: hasArchive,
        };
      }),
    });
  }

  return xtreamJson([]);
}

export async function handleXtreamGetM3u(
  request: Request,
  env: AppEnv,
  ctx: ExecutionContext,
  url: URL,
  portalKeyFor: (p: PortalConfig) => Promise<string>,
  logger: RequestLogger
): Promise<Response> {
  const username = url.searchParams.get("username") || "";
  const password = url.searchParams.get("password") || "";
  const auth = await resolveXtreamCredentials(env, username, password);
  if (!auth.ok) {
    return xtreamJson({ error: "Unauthorized" }, 401);
  }
  if (!auth.portal) {
    return xtreamJson({ error: "No Stalker-Portal configured" }, 400);
  }

  const portal = auth.portal;
  const portalKey = await portalKeyFor(portal);
  const proxyOpts = resolveProxyOptions(env, url, portal);

  const { session, result } = await runXtreamWithSession(env, ctx, portal, portalKey, proxyOpts, logger, async (s) => {
    const bundle = await getChannels(env, ctx, portal, portalKey, s.token, proxyOpts, false, logger);
    const vodRes = await getVodList(
      env,
      ctx,
      portal,
      portalKey,
      s.token,
      proxyOpts,
      { type: "vod", category: "*", page: 1, pages: 4 },
      logger
    ).catch(() => ({ items: [] as VodItem[], cached: false }));
    return { bundle, vodRes };
  });

  const streamMode = (url.searchParams.get("stream_mode") || url.searchParams.get("mode") || env.DEFAULT_STREAM_MODE || "redirect") === "proxy"
    ? "proxy"
    : "redirect";

  const qProxy = url.searchParams.get("proxy");
  const useProxy = qProxy !== null ? qProxy !== "0" && qProxy !== "false" : undefined;

  const m3u = generateM3U({
    origin: url.origin,
    portal,
    profile: session.profile,
    accountInfo: session.accountInfo,
    clientIp: request.headers.get("CF-Connecting-IP") || "Unknown",
    usedProxy: session.usedProxy,
    cached: result.bundle.cached,
    channels: result.bundle.channels,
    vodItems: result.vodRes.items,
    options: {
      type: "all",
      streamMode,
      useProxy,
      userAgent: url.searchParams.get("ua") || undefined,
      portalId: portal.id,
      apiKey: env.API_KEY?.trim() ? password : undefined,
      includeInfo: false,
    },
  });

  return new Response(m3u, {
    headers: withCors({
      "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
      "Content-Disposition": 'inline; filename="xtream.m3u8"',
    }),
  });
}

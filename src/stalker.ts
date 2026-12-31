import { cacheDeletePrefix, cacheGetJson, cachePutJson, portalCachePrefix, withJsonCache } from "./cache";
import { parseIntEnv } from "./config";
import { computeStalkerDeviceInfo, generateHardwareVersions } from "./crypto";
import type { RequestLogger } from "./logger";
import { fetchThroughProxy, proxyFetch } from "./proxy";
import type {
  AppEnv,
  Channel,
  EpgProgram,
  Genre,
  PortalConfig,
  ProxyFetchOptions,
  ProxyNode,
  ProxyScanResultItem,
  SeriesEpisode,
  StalkerAccountInfo,
  StalkerProfile,
  StalkerSession,
  StalkerUaProfile,
  VodCategory,
  VodItem,
} from "./types";

/**
 * Common Stalker/Ministra API endpoints across IPTV providers (ordered to avoid Nginx WAF 403s).
 */
export const CANDIDATE_API_PATHS = [
  "/stalker_portal/server/load.php",
  "/portal.php",
  "/server/load.php",
  "/stalker_portal/portal.php",
  "/c/server/load.php",
];

export const ALL_UA_PROFILES: StalkerUaProfile[] = ["mag", "mag-modern", "tivimate", "chrome-stb"];

export function resolveStalkerUserAgent(profile?: StalkerUaProfile, customUa?: string): string {
  switch (profile) {
    case "chrome-stb":
      return "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
    case "tivimate":
      return "TiviMate/5.1.5 (Linux; Android 12; TV Box)";
    case "mag-modern":
      return "Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 4 rev: 2738 Mobile Safari/533.3";
    case "mag":
      return "Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 2 rev: 250 Safari/533.3";
    default:
      return customUa || "Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 2 rev: 250 Safari/533.3";
  }
}

function portalApiUrl(portal: PortalConfig, apiPath?: string): string {
  const chosen = apiPath || portal.apiPath || CANDIDATE_API_PATHS[0];
  const normalized = chosen.startsWith("/") ? chosen : `/${chosen}`;
  return `${portal.protocol}://${portal.host}${normalized}`;
}

function portalReferer(portal: PortalConfig, apiPath?: string): string {
  const chosen = apiPath || portal.apiPath || CANDIDATE_API_PATHS[0];
  if (chosen.startsWith("/stalker_portal/")) {
    return `${portal.protocol}://${portal.host}/stalker_portal/c/`;
  }
  return `${portal.protocol}://${portal.host}/c/`;
}

export function buildStalkerHeaders(
  portal: PortalConfig,
  token = "",
  apiPath?: string,
  uaProfileOverride?: StalkerUaProfile
): Record<string, string> {
  const activeProfile = uaProfileOverride || portal.uaProfile;
  const linkType =
    portal.linkType ||
    (activeProfile === "tivimate" || activeProfile === "mag-modern" ? "Ethernet" : "WiFi");
  const tz = portal.timezone || "GMT";
  const headers: Record<string, string> = {
    Cookie: `mac=${portal.mac}; stb_lang=en; timezone=${tz}`,
    Referer: portalReferer(portal, apiPath),
    "User-Agent": resolveStalkerUserAgent(activeProfile, portal.userAgent),
    "X-User-Agent": `Model: ${portal.stbType}; Link: ${linkType}`,
    Accept:
      activeProfile === "chrome-stb"
        ? "application/json, text/javascript, */*; q=0.01"
        : "*/*",
    "Accept-Language": "en-US,en;q=0.9",
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  return headers;
}

function extractStreamId(cmd: string, fallbackId: string): string {
  if (!cmd) return fallbackId;
  const cleaned = cmd
    .replace(/^ffmpeg\s+/i, "")
    .replace(/^ffrt\d?\s+/i, "")
    .trim();
  const match = cleaned.match(/\/ch\/([^/?#\s]+)/i);
  if (match && match[1]) return match[1];
  if (/^\d+$/.test(cleaned)) return cleaned;
  return fallbackId || "unknown";
}

function normalizeLogoUrl(portal: PortalConfig, logo: string | undefined, kind: "live" | "vod" = "live"): string {
  if (!logo) return "";
  const trimmed = logo.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) return trimmed;
  if (trimmed.startsWith("/")) return `${portal.protocol}://${portal.host}${trimmed}`;
  if (kind === "live") return `${portal.protocol}://${portal.host}/stalker_portal/misc/logos/320/${trimmed}`;
  return `${portal.protocol}://${portal.host}${trimmed.startsWith("/") ? "" : "/"}${trimmed}`;
}

interface StalkerJsonResponse<T> {
  js?: T;
}

async function stalkerGetJson<T>(
  env: AppEnv,
  ctx: ExecutionContext | null,
  portal: PortalConfig,
  query: string,
  token: string,
  proxyOpts: ProxyFetchOptions,
  logger?: RequestLogger,
  apiPathOverride?: string,
  opts?: { uaProfile?: StalkerUaProfile; usePost?: boolean }
): Promise<{ data: StalkerJsonResponse<T>; usedProxy: string | null; status: number; apiPath: string }> {
  const apiPath = apiPathOverride || portal.apiPath || CANDIDATE_API_PATHS[0];
  const baseUrl = portalApiUrl(portal, apiPath);
  const usePost = opts?.usePost ?? Boolean(portal.usePost);
  const baseHeaders = buildStalkerHeaders(portal, token, apiPath, opts?.uaProfile);
  const url = usePost ? baseUrl : `${baseUrl}?${query}`;
  const init: RequestInit = usePost
    ? {
        method: "POST",
        headers: { ...baseHeaders, "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
        body: query,
      }
    : { headers: baseHeaders };

  let res = await proxyFetch(env, ctx, url, init, proxyOpts, logger);
  for (let retry = 0; retry < 2 && res.response.status === 429; retry++) {
    const retryAfterSec = Number.parseInt(res.response.headers.get("Retry-After") || "", 10);
    const delayMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0
      ? Math.min(2000, retryAfterSec * 1000)
      : 450 * (retry + 1) + Math.floor(Math.random() * 200);
    logger?.warn("stalker_429_backoff_retrying", { apiPath, retry: retry + 1, delayMs });
    await new Promise((r) => setTimeout(r, delayMs));
    res = await proxyFetch(env, ctx, url, init, proxyOpts, logger);
  }
  if (!res.response.ok) {
    throw new Error(`Stalker API HTTP ${res.response.status} ${res.response.statusText}`);
  }
  let text = await res.response.text();
  if (!text.trim()) {
    // Transient empty 200 responses occur intermittently on some XUI/Stalker portals (e.g. livebox.pro)
    logger?.warn("stalker_empty_body_retrying", { apiPath, status: res.response.status });
    await new Promise((r) => setTimeout(r, 150));
    res = await proxyFetch(env, ctx, url, init, proxyOpts, logger);
    if (!res.response.ok) {
      throw new Error(`Stalker API HTTP ${res.response.status} ${res.response.statusText}`);
    }
    text = await res.response.text();
  }
  try {
    return {
      data: JSON.parse(text) as StalkerJsonResponse<T>,
      usedProxy: res.usedProxy,
      status: res.response.status,
      apiPath,
    };
  } catch {
    throw new Error(`Stalker API returned non-JSON body: ${text.slice(0, 120)}`);
  }
}

async function getCachedApiPath(env: AppEnv, portal: PortalConfig): Promise<string | null> {
  if (portal.apiPath) return portal.apiPath;
  const cached = await cacheGetJson<{ apiPath: string }>(env, `portal:apipath:${portal.protocol}:${portal.host}`);
  return cached?.apiPath || null;
}

async function saveCachedApiPath(env: AppEnv, ctx: ExecutionContext | null, portal: PortalConfig, apiPath: string): Promise<void> {
  const write = cachePutJson(env, `portal:apipath:${portal.protocol}:${portal.host}`, { apiPath }, 7 * 24 * 60 * 60);
  if (ctx) {
    ctx.waitUntil(write);
  } else {
    await write;
  }
}

/**
 * Tests a Stalker portal handshake (auto-trying common API paths like /portal.php)
 * strictly through the specified proxy node with no direct fallback.
 */
export async function probePortalViaProxy(
  portal: PortalConfig,
  proxy: ProxyNode,
  timeoutMs = 5500
): Promise<ProxyScanResultItem> {
  const start = Date.now();
  const pathsToTry = portal.apiPath ? [portal.apiPath] : CANDIDATE_API_PATHS.slice(0, 3);
  let lastError = "No handshake token returned";
  let lastStatus: number | undefined;

  try {
    for (const apiPath of pathsToTry) {
      const base = portalApiUrl(portal, apiPath);
      const headers = buildStalkerHeaders(portal, "", apiPath);
      const hsResp = await fetchThroughProxy(
        `${base}?type=stb&action=handshake&token=&JsHttpRequest=1-xml`,
        { method: "GET", headers },
        proxy,
        timeoutMs
      );
      lastStatus = hsResp.status;
      if (hsResp.status === 404 || hsResp.status === 405) {
        lastError = `Portal HTTP ${hsResp.status} on ${apiPath}`;
        continue;
      }
      if (!hsResp.ok) {
        return {
          proxy,
          hit: false,
          status: hsResp.status,
          durationMs: Date.now() - start,
          error: `Portal HTTP ${hsResp.status}`,
        };
      }

      const hsText = await hsResp.text();
      let hsJson: StalkerJsonResponse<{ token?: string }>;
      try {
        hsJson = JSON.parse(hsText) as StalkerJsonResponse<{ token?: string }>;
      } catch {
        lastError = "Non-JSON response (blocked or captive page)";
        continue;
      }

      const token = hsJson.js?.token || "";
      if (!token) {
        lastError = "No handshake token returned";
        continue;
      }

      const result: ProxyScanResultItem = {
        proxy,
        hit: true,
        status: hsResp.status,
        durationMs: Date.now() - start,
        tokenReceived: true,
      };

      // Best-effort profile & account_info enrichment using the same proxy & discovered path
      try {
        const { hwVersion, hwVersion2 } = await generateHardwareVersions(portal.mac, portal.serial);
        const metrics = encodeURIComponent(
          JSON.stringify({ mac: portal.mac, model: "", type: "STB", uid: "", device: "", random: "" })
        );
        const profQuery =
          `type=stb&action=get_profile` +
          `&hd=1&ver=ImageDescription:%200.2.18-r14-pub-250;%20PORTAL%20version:%205.5.0;%20API%20Version:%20328;` +
          `&num_banks=2&sn=${encodeURIComponent(portal.serial)}` +
          `&stb_type=${encodeURIComponent(portal.stbType)}&client_type=STB&image_version=218&video_out=hdmi` +
          `&device_id=${encodeURIComponent(portal.deviceId)}&device_id2=${encodeURIComponent(portal.deviceId2)}` +
          `&signature=&auth_second_step=1&hw_version=${encodeURIComponent(hwVersion)}` +
          `&not_valid_token=0&metrics=${metrics}` +
          `&hw_version_2=${encodeURIComponent(hwVersion2)}&api_signature=${encodeURIComponent(portal.apiSignature)}` +
          `&prehash=&JsHttpRequest=1-xml`;

        const authHeaders = buildStalkerHeaders(portal, token, apiPath);
        const profResp = await fetchThroughProxy(`${base}?${profQuery}`, { method: "GET", headers: authHeaders }, proxy, Math.min(timeoutMs, 4000));
        if (profResp.ok) {
          const profJson = JSON.parse(await profResp.text()) as StalkerJsonResponse<StalkerProfile>;
          const prof = profJson.js && !Array.isArray(profJson.js) ? profJson.js : {};
          if (prof.ip) result.serverIp = String(prof.ip);
          if (prof.storages && typeof prof.storages === "object") {
            const first = Object.values(prof.storages)[0];
            if (first && first.max_online !== undefined) result.maxOnline = first.max_online;
          }
        }

        const accResp = await fetchThroughProxy(
          `${base}?type=account_info&action=get_main_info&JsHttpRequest=1-xml`,
          { method: "GET", headers: authHeaders },
          proxy,
          Math.min(timeoutMs, 4000)
        );
        if (accResp.ok) {
          const accJson = JSON.parse(await accResp.text()) as StalkerJsonResponse<StalkerAccountInfo>;
          const acc = accJson.js && !Array.isArray(accJson.js) ? accJson.js : {};
          if (acc.end_date) result.expires = String(acc.end_date);
          if (acc.tariff_plan) result.tariff = String(acc.tariff_plan);
        }
      } catch {
        // Handshake already succeeded; keep the hit even if enrichment timed out.
      }

      return result;
    }

    return {
      proxy,
      hit: false,
      status: lastStatus,
      durationMs: Date.now() - start,
      error: lastError,
    };
  } catch (err) {
    return {
      proxy,
      hit: false,
      durationMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function createFreshSession(
  env: AppEnv,
  ctx: ExecutionContext | null,
  portal: PortalConfig,
  proxyOpts: ProxyFetchOptions,
  logger?: RequestLogger
): Promise<StalkerSession> {
  const autoIds = portal.autoDeviceIds !== false;
  const computed = autoIds
    ? await computeStalkerDeviceInfo(portal.mac, {
        serial: portal.serial,
        deviceId: portal.deviceId,
        deviceId2: portal.deviceId2,
        signature: portal.signature,
      })
    : {
        sn: portal.serial,
        snCut: portal.serial,
        deviceId: portal.deviceId,
        deviceId2: portal.deviceId2,
        signature: portal.signature || "",
      };

  const { hwVersion, hwVersion2 } = await generateHardwareVersions(portal.mac, computed.snCut || portal.serial);
  portal.hwVersion = hwVersion;
  portal.hwVersion2 = hwVersion2;

  // Determine ordered list of candidate API paths (explicit -> cached -> defaults)
  const cachedPath = await getCachedApiPath(env, portal);
  const pathCandidates: string[] = [];
  if (portal.apiPath) pathCandidates.push(portal.apiPath);
  else if (cachedPath) {
    pathCandidates.push(cachedPath, ...CANDIDATE_API_PATHS.filter((p) => p !== cachedPath));
  } else {
    pathCandidates.push(...CANDIDATE_API_PATHS);
  }

  // Step 1: initial handshake with automatic API-path & prehash=0 detection
  const handshakeQueries = [
    "type=stb&action=handshake&token=&prehash=0&JsHttpRequest=1-xml",
    "type=stb&action=handshake&token=&JsHttpRequest=1-xml",
  ];
  let hs1: Awaited<ReturnType<typeof stalkerGetJson<{ token?: string }>>> | null = null;
  let activeApiPath = pathCandidates[0];
  let lastError = "Portal handshake did not return an initial token";
  let lastTransportError = "";

  for (const candidate of pathCandidates) {
    let stopPath = false;
    for (const hsQuery of handshakeQueries) {
      try {
        const attempt = await stalkerGetJson<{ token?: string }>(
          env,
          ctx,
          portal,
          hsQuery,
          "",
          proxyOpts,
          logger,
          candidate
        );
        if (attempt.data.js?.token) {
          hs1 = attempt;
          activeApiPath = candidate;
          portal.apiPath = candidate;
          if (candidate !== cachedPath) {
            await saveCachedApiPath(env, ctx, portal, candidate);
          }
          stopPath = true;
          break;
        }
        lastError = `Portal handshake returned empty token on ${candidate}`;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        lastError = msg;
        if (/timed out|all in proxy|cannot connect|truncated|connection closed|socks/i.test(msg)) {
          lastTransportError = msg;
        }
        logger?.warn("handshake_path_attempt_failed", { apiPath: candidate, error: msg });
        // Move straight to next path on 404/405
        if (/HTTP\s+(404|405)/i.test(msg)) break;
      }
    }
    if (stopPath && hs1) break;
  }

  if (!hs1 || !hs1.data.js?.token) {
    throw new Error(lastTransportError || lastError);
  }
  const initialToken = hs1.data.js.token;

  // Step 2: get_profile (authenticate STB with computed or explicit device identifiers)
  const metrics = encodeURIComponent(
    JSON.stringify({
      mac: portal.mac,
      model: "",
      type: "STB",
      uid: "",
      device: "",
      random: "",
    })
  );
  const profileQuery =
    `type=stb&action=get_profile` +
    `&hd=1&ver=ImageDescription:%200.2.18-r14-pub-250;%20PORTAL%20version:%205.5.0;%20API%20Version:%20328;` +
    `&num_banks=2&sn=${encodeURIComponent(computed.snCut)}` +
    `&stb_type=${encodeURIComponent(portal.stbType)}&client_type=STB&image_version=218&video_out=hdmi` +
    `&device_id=${encodeURIComponent(computed.deviceId)}&device_id2=${encodeURIComponent(computed.deviceId2)}` +
    `&signature=${encodeURIComponent(computed.signature)}&auth_second_step=1&hw_version=${encodeURIComponent(hwVersion)}` +
    `&not_valid_token=0&metrics=${metrics}` +
    `&hw_version_2=${encodeURIComponent(hwVersion2)}&api_signature=${encodeURIComponent(portal.apiSignature)}` +
    `&prehash=&JsHttpRequest=1-xml`;

  let profile: StalkerProfile = {};
  let profProxy: string | null = null;
  try {
    const profRes = await stalkerGetJson<StalkerProfile>(
      env,
      ctx,
      portal,
      profileQuery,
      initialToken,
      proxyOpts,
      logger,
      activeApiPath
    );
    profProxy = profRes.usedProxy;
    if (profRes.data.js && !Array.isArray(profRes.data.js)) {
      profile = profRes.data.js;
    }
  } catch (err) {
    logger?.warn("get_profile_failed", { error: err instanceof Error ? err.message : String(err) });
  }

  // Step 3: optional second handshake WITH Bearer token; skip when portal.skipSecondHandshake is true
  let finalToken = initialToken;
  if (!portal.skipSecondHandshake) {
    try {
      const hs2 = await stalkerGetJson<{ token?: string }>(
        env,
        ctx,
        portal,
        `type=stb&action=handshake&token=${encodeURIComponent(initialToken)}&JsHttpRequest=1-xml`,
        initialToken,
        proxyOpts,
        logger,
        activeApiPath
      );
      if (hs2.data.js?.token) {
        finalToken = hs2.data.js.token;
      }
    } catch (err) {
      logger?.warn("second_handshake_fallback", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Step 4: account_info
  let accountInfo: StalkerAccountInfo = {};
  try {
    const accRes = await stalkerGetJson<StalkerAccountInfo>(
      env,
      ctx,
      portal,
      "type=account_info&action=get_main_info&JsHttpRequest=1-xml",
      finalToken,
      proxyOpts,
      logger,
      activeApiPath
    );
    if (accRes.data.js && !Array.isArray(accRes.data.js)) {
      accountInfo = accRes.data.js;
    }
  } catch (err) {
    logger?.warn("account_info_failed", {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  return {
    token: finalToken,
    profile,
    accountInfo,
    obtainedAt: Date.now(),
    cached: false,
    usedProxy: hs1.usedProxy || profProxy,
  };
}

function sessionCacheScope(proxyOpts: ProxyFetchOptions): string {
  const mode = proxyOpts.mode || "direct_first";
  if (mode === "direct_only") return "direct";
  if (mode === "proxy_only") {
    const p = proxyOpts.customProxy || proxyOpts.preferredProxy;
    return p ? `pin:${p.protocol}:${p.ip}:${p.port}` : "proxy_only:in";
  }
  return "auto";
}

export async function getSession(
  env: AppEnv,
  ctx: ExecutionContext | null,
  portal: PortalConfig,
  portalKey: string,
  proxyOpts: ProxyFetchOptions,
  forceRefresh = false,
  logger?: RequestLogger
): Promise<StalkerSession> {
  if (!portal.apiPath) {
    const cachedPath = await getCachedApiPath(env, portal);
    if (cachedPath) portal.apiPath = cachedPath;
  }
  const ttl = parseIntEnv(env.TOKEN_CACHE_TTL, 1800, 60);
  const scope = sessionCacheScope(proxyOpts);
  const key = `${portalCachePrefix(portalKey)}session:${scope}`;
  const result = await withJsonCache<StalkerSession>(
    env,
    ctx,
    key,
    ttl,
    forceRefresh,
    () => createFreshSession(env, ctx, portal, proxyOpts, logger),
    (s) => {
      if (!s.token) return false;
      // Reject legacy sessions obtained through non-Indian proxies when proxy_only is active
      if (proxyOpts.mode === "proxy_only" && s.usedProxy && !/\(IN\)|\(CUSTOM\)/i.test(s.usedProxy)) {
        return false;
      }
      return true;
    }
  );
  return { ...result.value, cached: result.hit };
}

export async function invalidateSession(env: AppEnv, portalKey: string): Promise<void> {
  await cacheDeletePrefix(env, `${portalCachePrefix(portalKey)}session`);
}

export async function getGenres(
  env: AppEnv,
  ctx: ExecutionContext | null,
  portal: PortalConfig,
  portalKey: string,
  token: string,
  proxyOpts: ProxyFetchOptions,
  bypass = false,
  logger?: RequestLogger
): Promise<{ genres: Genre[]; cached: boolean }> {
  const ttl = parseIntEnv(env.PLAYLIST_CACHE_TTL, 900, 60);
  const key = `${portalCachePrefix(portalKey)}genres`;
  const res = await withJsonCache<Genre[]>(
    env,
    ctx,
    key,
    ttl,
    bypass,
    async () => {
      const api = await stalkerGetJson<Genre[]>(
        env,
        ctx,
        portal,
        "type=itv&action=get_genres&JsHttpRequest=1-xml",
        token,
        proxyOpts,
        logger
      );
      return Array.isArray(api.data.js) ? api.data.js : [];
    },
    (arr) => arr.length > 0
  );
  return { genres: res.value, cached: res.hit };
}

async function fetchOrderedChannels(
  env: AppEnv,
  ctx: ExecutionContext | null,
  portal: PortalConfig,
  token: string,
  proxyOpts: ProxyFetchOptions,
  logger?: RequestLogger,
  maxPages = 20
): Promise<Array<Record<string, unknown>>> {
  const all: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  for (let page = 1; page <= maxPages; page++) {
    const query = `type=itv&action=get_ordered_list&genre=*&force_ch_link_check=&fav=0&sortby=number&hd=0&p=${page}&JsHttpRequest=1-xml`;
    const api = await stalkerGetJson<{ data?: Array<Record<string, unknown>>; total_items?: number | string }>(
      env,
      ctx,
      portal,
      query,
      token,
      proxyOpts,
      logger
    );
    const list = Array.isArray(api.data.js?.data) ? api.data.js!.data : [];
    if (list.length === 0) break;
    let added = 0;
    for (const item of list) {
      const key = String(item.id ?? item.cmd ?? `${page}-${added}`);
      if (!seen.has(key)) {
        seen.add(key);
        all.push(item);
        added++;
      }
    }
    if (added === 0) break;
    const total = Number(api.data.js?.total_items ?? 0);
    if (total > 0 && all.length >= total) break;
  }
  return all;
}

export async function getChannels(
  env: AppEnv,
  ctx: ExecutionContext | null,
  portal: PortalConfig,
  portalKey: string,
  token: string,
  proxyOpts: ProxyFetchOptions,
  bypass = false,
  logger?: RequestLogger
): Promise<{ channels: Channel[]; genres: Genre[]; cached: boolean }> {
  const ttl = parseIntEnv(env.PLAYLIST_CACHE_TTL, 900, 60);
  const cacheKey = `${portalCachePrefix(portalKey)}channels:v2`;

  const res = await withJsonCache<{ channels: Channel[]; genres: Genre[] }>(
    env,
    ctx,
    cacheKey,
    ttl,
    bypass,
    async () => {
      const syncMode = portal.channelSyncMode || "auto";
      const genresPromise = getGenres(env, ctx, portal, portalKey, token, proxyOpts, bypass, logger).catch(() => ({
        genres: [] as Genre[],
        cached: false,
      }));

      let rawItems: Array<Record<string, unknown>> = [];
      let allErr: Error | null = null;

      if (syncMode !== "ordered") {
        try {
          const channelsApi = await stalkerGetJson<{ data?: Array<Record<string, unknown>> }>(
            env,
            ctx,
            portal,
            "type=itv&action=get_all_channels&JsHttpRequest=1-xml",
            token,
            proxyOpts,
            logger
          );
          rawItems = Array.isArray(channelsApi.data.js?.data) ? channelsApi.data.js!.data : [];
        } catch (err) {
          allErr = err instanceof Error ? err : new Error(String(err));
          logger?.warn("get_all_channels_failed", { error: allErr.message, syncMode });
        }
      }

      if (rawItems.length === 0 && syncMode !== "all") {
        try {
          rawItems = await fetchOrderedChannels(env, ctx, portal, token, proxyOpts, logger, 20);
          logger?.info("get_ordered_list_fallback_result", { count: rawItems.length });
        } catch (err) {
          if (allErr) throw allErr;
          throw err;
        }
      }

      if (rawItems.length === 0 && allErr) {
        throw allErr;
      }

      const genresResult = await genresPromise;
      const groupMap = new Map<string, string>();
      for (const g of genresResult.genres) {
        groupMap.set(String(g.id), g.title || "Other");
      }

      const channels: Channel[] = rawItems.map((item, idx) => {
        const id = String(item.id ?? idx + 1);
        const name = String(item.name || "Unknown");
        const cmd = String(item.cmd || "");
        const genreId = String(item.tv_genre_id || "");
        const rawDur = Number(item.tv_archive_duration || 0);
        const archiveDuration =
          Number.isFinite(rawDur) && rawDur > 0
            ? rawDur >= 24
              ? Math.max(1, Math.min(30, Math.round(rawDur / 24)))
              : Math.min(30, rawDur)
            : undefined;
        return {
          id,
          name,
          cmd,
          streamId: extractStreamId(cmd, id),
          tvgId: String(item.xmltv_id || ""),
          genreId,
          groupTitle: groupMap.get(genreId) || "Other",
          logo: normalizeLogoUrl(portal, item.logo ? String(item.logo) : "", "live"),
          number: item.number ? String(item.number) : undefined,
          hd: item.hd === 1 || item.hd === "1" || /\b(HD|FHD|4K|UHD)\b/i.test(name),
          archive: item.enable_tv_archive === 1 || item.enable_tv_archive === "1" || Boolean(archiveDuration),
          archiveDuration,
        };
      });

      return { channels, genres: genresResult.genres };
    },
    (bundle) => bundle.channels.length > 0
  );

  return { channels: res.value.channels, genres: res.value.genres, cached: res.hit };
}

export interface DiagnoseCheck {
  step: string;
  apiPath: string;
  uaProfile: StalkerUaProfile;
  method: "GET" | "POST";
  ok: boolean;
  status?: number;
  detail: string;
  channelCount?: number;
}

/**
 * Probes combinations of API path, UA profile, GET/POST, autoDeviceIds, skipSecondHandshake,
 * and get_all_channels vs get_ordered_list to recommend a working config for stubborn portals.
 */
export async function diagnosePortal(
  env: AppEnv,
  ctx: ExecutionContext | null,
  portal: PortalConfig,
  proxyOpts: ProxyFetchOptions,
  logger?: RequestLogger
): Promise<{
  ok: boolean;
  checks: DiagnoseCheck[];
  recommendedPatch: Partial<PortalConfig> | null;
  summary: string;
}> {
  const checks: DiagnoseCheck[] = [];
  const uaProfilesToTry: StalkerUaProfile[] = portal.uaProfile
    ? [portal.uaProfile, ...ALL_UA_PROFILES.filter((u) => u !== portal.uaProfile)]
    : ["mag", "tivimate", "chrome-stb"];

  let winningPath = "";
  let winningUa: StalkerUaProfile = portal.uaProfile || "mag";
  let winningPost = false;
  let winningToken = "";

  // 1. Discover working handshake (apiPath × uaProfile × GET/POST)
  for (const apiPath of CANDIDATE_API_PATHS) {
    let found = false;
    for (const uaProfile of uaProfilesToTry.slice(0, 3)) {
      for (const usePost of [false, true]) {
        const method = usePost ? "POST" : "GET";
        try {
          const res = await stalkerGetJson<{ token?: string }>(
            env,
            ctx,
            portal,
            "type=stb&action=handshake&token=&prehash=0&JsHttpRequest=1-xml",
            "",
            proxyOpts,
            logger,
            apiPath,
            { uaProfile, usePost }
          );
          const token = res.data.js?.token || "";
          if (token) {
            checks.push({ step: "handshake", apiPath, uaProfile, method, ok: true, status: res.status, detail: "Token received" });
            winningPath = apiPath;
            winningUa = uaProfile;
            winningPost = usePost;
            winningToken = token;
            found = true;
            break;
          }
          checks.push({ step: "handshake", apiPath, uaProfile, method, ok: false, status: res.status, detail: "Empty token" });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          checks.push({ step: "handshake", apiPath, uaProfile, method, ok: false, detail: msg.slice(0, 90) });
          if (/HTTP\s+(404|405)/i.test(msg)) {
            if (!usePost) continue;
            break;
          }
        }
        // Only try POST if GET returned a 403/405/non-JSON
        if (!usePost && checks[checks.length - 1] && /HTTP\s+404/i.test(checks[checks.length - 1].detail)) break;
      }
      if (found) break;
    }
    if (found) break;
  }

  if (!winningToken) {
    return {
      ok: false,
      checks,
      recommendedPatch: null,
      summary: "No handshake token returned across tested API paths & UA profiles. Portal likely blocks Cloudflare IPs — try a private CUSTOM_PROXY_URL or proxy_first mode.",
    };
  }

  // 2. Test get_profile with auto-computed device IDs
  const tempPortal: PortalConfig = {
    ...portal,
    apiPath: winningPath,
    uaProfile: winningUa,
    usePost: winningPost,
    autoDeviceIds: true,
  };
  const computed = await computeStalkerDeviceInfo(portal.mac, {
    serial: portal.serial,
    deviceId: portal.deviceId,
    deviceId2: portal.deviceId2,
    signature: portal.signature,
  });
  const { hwVersion, hwVersion2 } = await generateHardwareVersions(portal.mac, computed.snCut);
  let profileStatus: string | number | undefined;
  try {
    const metrics = encodeURIComponent(JSON.stringify({ mac: portal.mac, model: "", type: "STB", uid: "", device: "", random: "" }));
    const pq =
      `type=stb&action=get_profile&hd=1&ver=ImageDescription:%200.2.18-r14-pub-250;%20PORTAL%20version:%205.5.0;%20API%20Version:%20328;` +
      `&num_banks=2&sn=${encodeURIComponent(computed.snCut)}&stb_type=${encodeURIComponent(portal.stbType)}&client_type=STB&image_version=218&video_out=hdmi` +
      `&device_id=${encodeURIComponent(computed.deviceId)}&device_id2=${encodeURIComponent(computed.deviceId2)}` +
      `&signature=${encodeURIComponent(computed.signature)}&auth_second_step=1&hw_version=${encodeURIComponent(hwVersion)}` +
      `&not_valid_token=0&metrics=${metrics}&hw_version_2=${encodeURIComponent(hwVersion2)}&api_signature=${encodeURIComponent(portal.apiSignature)}` +
      `&prehash=&JsHttpRequest=1-xml`;
    const profRes = await stalkerGetJson<StalkerProfile>(env, ctx, tempPortal, pq, winningToken, proxyOpts, logger, winningPath, { uaProfile: winningUa, usePost: winningPost });
    profileStatus = profRes.data.js && !Array.isArray(profRes.data.js) ? profRes.data.js.status : undefined;
    checks.push({ step: "get_profile", apiPath: winningPath, uaProfile: winningUa, method: winningPost ? "POST" : "GET", ok: true, status: profRes.status, detail: `status=${String(profileStatus ?? "ok")}` });
  } catch (err) {
    checks.push({ step: "get_profile", apiPath: winningPath, uaProfile: winningUa, method: winningPost ? "POST" : "GET", ok: false, detail: (err instanceof Error ? err.message : String(err)).slice(0, 90) });
  }

  // 3. Test get_all_channels vs get_ordered_list (page 1) WITHOUT 2nd handshake
  let recommendedSync: "all" | "ordered" | "auto" = "auto";
  let chCount = 0;
  try {
    const allRes = await stalkerGetJson<{ data?: Array<Record<string, unknown>> }>(
      env, ctx, tempPortal, "type=itv&action=get_all_channels&JsHttpRequest=1-xml", winningToken, proxyOpts, logger, winningPath, { uaProfile: winningUa, usePost: winningPost }
    );
    const list = Array.isArray(allRes.data.js?.data) ? allRes.data.js!.data : [];
    checks.push({ step: "get_all_channels", apiPath: winningPath, uaProfile: winningUa, method: winningPost ? "POST" : "GET", ok: list.length > 0, status: allRes.status, channelCount: list.length, detail: `${list.length} channels` });
    if (list.length > 0) {
      recommendedSync = "all";
      chCount = list.length;
    }
  } catch (err) {
    checks.push({ step: "get_all_channels", apiPath: winningPath, uaProfile: winningUa, method: winningPost ? "POST" : "GET", ok: false, detail: (err instanceof Error ? err.message : String(err)).slice(0, 90) });
  }

  if (chCount === 0) {
    try {
      const ordRes = await stalkerGetJson<{ data?: Array<Record<string, unknown>>; total_items?: number | string }>(
        env, ctx, tempPortal, "type=itv&action=get_ordered_list&genre=*&force_ch_link_check=&fav=0&sortby=number&hd=0&p=1&JsHttpRequest=1-xml", winningToken, proxyOpts, logger, winningPath, { uaProfile: winningUa, usePost: winningPost }
      );
      const list = Array.isArray(ordRes.data.js?.data) ? ordRes.data.js!.data : [];
      const total = Number(ordRes.data.js?.total_items ?? list.length) || list.length;
      checks.push({ step: "get_ordered_list", apiPath: winningPath, uaProfile: winningUa, method: winningPost ? "POST" : "GET", ok: list.length > 0, status: ordRes.status, channelCount: total, detail: `page 1: ${list.length} (total ~${total})` });
      if (list.length > 0) {
        recommendedSync = "ordered";
        chCount = total;
      }
    } catch (err) {
      checks.push({ step: "get_ordered_list", apiPath: winningPath, uaProfile: winningUa, method: winningPost ? "POST" : "GET", ok: false, detail: (err instanceof Error ? err.message : String(err)).slice(0, 90) });
    }
  }

  const patch: Partial<PortalConfig> = {
    apiPath: winningPath,
    uaProfile: winningUa,
    usePost: winningPost,
    autoDeviceIds: true,
    skipSecondHandshake: chCount > 0,
    channelSyncMode: recommendedSync,
  };

  return {
    ok: chCount > 0,
    checks,
    recommendedPatch: patch,
    summary:
      chCount > 0
        ? `Working config found! ${chCount} channels via ${winningPath} (${winningUa}, ${winningPost ? "POST" : "GET"}, ${recommendedSync}).`
        : `Handshake OK via ${winningPath}, profile status=${String(profileStatus ?? "?")}, but channels returned empty/unauthorized — MAC may be inactive/expired on provider side or need matching serial/device_id.`,
  };
}

export async function getVodCategories(
  env: AppEnv,
  ctx: ExecutionContext | null,
  portal: PortalConfig,
  portalKey: string,
  token: string,
  proxyOpts: ProxyFetchOptions,
  type: "vod" | "series" = "vod",
  bypass = false,
  logger?: RequestLogger
): Promise<VodCategory[]> {
  const ttl = parseIntEnv(env.VOD_CACHE_TTL, 1800, 60);
  const key = `${portalCachePrefix(portalKey)}${type}:categories`;
  const res = await withJsonCache<VodCategory[]>(
    env,
    ctx,
    key,
    ttl,
    bypass,
    async () => {
      const api = await stalkerGetJson<VodCategory[]>(
        env,
        ctx,
        portal,
        `type=${type}&action=get_categories&JsHttpRequest=1-xml`,
        token,
        proxyOpts,
        logger
      );
      return Array.isArray(api.data.js) ? api.data.js : [];
    },
    (arr) => arr.length > 0
  );
  return res.value;
}

export async function getVodList(
  env: AppEnv,
  ctx: ExecutionContext | null,
  portal: PortalConfig,
  portalKey: string,
  token: string,
  proxyOpts: ProxyFetchOptions,
  opts: { type: "vod" | "series"; category?: string; page?: number; pages?: number; search?: string; bypass?: boolean },
  logger?: RequestLogger
): Promise<{ items: VodItem[]; categories: VodCategory[]; totalItems: number; page: number; cached: boolean }> {
  const page = Math.max(1, opts.page ?? 1);
  const pages = Math.min(12, Math.max(1, opts.pages ?? 1));
  const category = opts.category || "*";
  const search = (opts.search || "").trim();
  const ttl = parseIntEnv(env.VOD_CACHE_TTL, 1800, 60);
  const cacheKey = `${portalCachePrefix(portalKey)}${opts.type}:v6:list:${category}:p${page}x${pages}:${search.toLowerCase()}`;

  const mapRawItem = (
    item: Record<string, unknown>,
    idx: number,
    catMap: Map<string, string>,
    forceSeries: boolean
  ): VodItem => {
    const catId = String(item.category_id || "");
    const name = String(item.name || item.o_name || "Untitled");
    const groupTitle = catMap.get(catId) || (forceSeries ? "Series" : "VOD");
    return {
      id: String(item.id ?? idx + 1),
      name,
      cmd: String(item.cmd || ""),
      categoryId: catId,
      groupTitle,
      logo: normalizeLogoUrl(
        portal,
        item.screenshot_uri ? String(item.screenshot_uri) : item.logo ? String(item.logo) : "",
        "vod"
      ),
      year: item.year ? String(item.year) : undefined,
      rating: item.rating_imdb ? String(item.rating_imdb) : item.rating_kinopoisk ? String(item.rating_kinopoisk) : undefined,
      duration: item.time ? String(item.time) : undefined,
      description: item.description ? String(item.description) : undefined,
      genres: item.genres_str ? String(item.genres_str) : undefined,
      director: item.director ? String(item.director) : undefined,
      actors: item.actors ? String(item.actors) : undefined,
      hd: item.hd === 1 || item.hd === "1" || /\b(HD|FHD|4K|UHD)\b/i.test(name),
      isSeries:
        forceSeries ||
        item.is_series === 1 ||
        item.is_series === "1" ||
        /\b(tv\s*shows?|tv\s*serials?|web\s*series|\|\s*series)\b/i.test(groupTitle),
    };
  };

  const fetchOrderedPage = async (
    reqType: "vod" | "series",
    reqCat: string,
    reqPage: number,
    reqSearch: string
  ): Promise<{ raw: Array<Record<string, unknown>>; total: number }> => {
    const searchPart = reqSearch ? `&search=${encodeURIComponent(reqSearch)}` : "";
    const queries = [
      `type=${reqType}&action=get_ordered_list&category=${encodeURIComponent(reqCat)}&p=${reqPage}&search=${encodeURIComponent(reqSearch)}&sortby=added&JsHttpRequest=1-xml`,
    ];
    if (reqPage === 1 && !reqSearch && reqCat === "*") {
      queries.push(
        `type=${reqType}&action=get_ordered_list&category=0&movie_id=0&season_id=0&episode_id=0&p=${reqPage}&sortby=added&JsHttpRequest=1-xml`,
        `type=${reqType}&action=get_ordered_list&genre=*&fav=0&hd=0&not_ended=0&p=${reqPage}${searchPart}&JsHttpRequest=1-xml`
      );
    } else if (!reqSearch) {
      queries.push(
        `type=${reqType}&action=get_ordered_list&category=${encodeURIComponent(reqCat)}&movie_id=0&season_id=0&episode_id=0&p=${reqPage}&JsHttpRequest=1-xml`
      );
    }

    let lastErr: unknown = null;
    let hadValidResponse = false;
    for (const q of queries) {
      try {
        const resApi = await stalkerGetJson<{ data?: Array<Record<string, unknown>>; total_items?: number | string }>(
          env,
          ctx,
          portal,
          q,
          token,
          proxyOpts,
          logger
        );
        hadValidResponse = true;
        const raw = Array.isArray(resApi.data.js?.data)
          ? resApi.data.js!.data
          : Array.isArray(resApi.data.js)
            ? (resApi.data.js as unknown as Array<Record<string, unknown>>)
            : [];
        const total = Number(resApi.data.js?.total_items ?? raw.length) || raw.length;
        if (raw.length > 0) {
          return { raw, total };
        }
      } catch (err) {
        lastErr = err;
        logger?.warn("vod_ordered_list_attempt_failed", {
          type: reqType,
          category: reqCat,
          page: reqPage,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (!hadValidResponse && lastErr) throw lastErr;
    return { raw: [], total: 0 };
  };

  const fetchOrderedPages = async (
    reqType: "vod" | "series",
    reqCat: string,
    startPage: number,
    numPages: number,
    reqSearch: string
  ): Promise<{ raw: Array<Record<string, unknown>>; total: number }> => {
    const first = await fetchOrderedPage(reqType, reqCat, startPage, reqSearch);
    const raw = [...first.raw];
    const total = first.total;
    if (numPages <= 1 || raw.length === 0) {
      return { raw, total };
    }
    const maxExtra = total > raw.length ? Math.min(numPages - 1, Math.ceil(total / raw.length) - 1) : numPages - 1;
    if (maxExtra <= 0) {
      return { raw, total };
    }
    const extraPageNums = Array.from({ length: maxExtra }, (_, i) => startPage + i + 1);
    const extraResults: Array<{ raw: Array<Record<string, unknown>>; total: number }> = [];
    for (let i = 0; i < extraPageNums.length; i += 3) {
      const chunk = extraPageNums.slice(i, i + 3);
      const chunkRes = await Promise.all(
        chunk.map((p) =>
          fetchOrderedPage(reqType, reqCat, p, reqSearch).catch(() => ({ raw: [] as Array<Record<string, unknown>>, total: 0 }))
        )
      );
      extraResults.push(...chunkRes);
    }
    const seenIds = new Set(raw.map((it, idx) => String(it.id ?? idx)));
    for (const er of extraResults) {
      for (const it of er.raw) {
        const idKey = String(it.id ?? "");
        if (!idKey || !seenIds.has(idKey)) {
          if (idKey) seenIds.add(idKey);
          raw.push(it);
        }
      }
    }
    return { raw, total };
  };

  const res = await withJsonCache<{ items: VodItem[]; categories: VodCategory[]; totalItems: number }>(
    env,
    ctx,
    cacheKey,
    ttl,
    Boolean(opts.bypass),
    async () => {
      const [categories, firstBundle] = await Promise.all([
        getVodCategories(env, ctx, portal, portalKey, token, proxyOpts, opts.type, Boolean(opts.bypass), logger).catch((err) => {
          logger?.warn("vod_categories_failed", { type: opts.type, error: err instanceof Error ? err.message : String(err) });
          return [] as VodCategory[];
        }),
        fetchOrderedPages(opts.type, category, page, pages, search),
      ]);

      const catMap = new Map<string, string>();
      for (const c of categories) {
        catMap.set(String(c.id), c.title || (opts.type === "series" ? "Series" : "Movies"));
      }

      const rawItems = firstBundle.raw;
      let totalItems = firstBundle.total;

      let items: VodItem[] = rawItems.map((item, idx) => mapRawItem(item, idx, catMap, opts.type === "series"));
      let effectiveCategories = categories;

      // For VOD Movies on default category=*, keep movies only and top up from movie categories if mixed with series
      if (opts.type === "vod" && category === "*" && !search && items.length > 0) {
        const movieOnly = items.filter((it) => !it.isSeries);
        const movieCats = categories.filter(
          (c) =>
            String(c.id) !== "*" &&
            !/series|show|serial|episode|upcoming|trailer|\bcam\b|hdts/i.test(String(c.title || ""))
        );
        const fallbackCats = movieCats.length > 0
          ? movieCats
          : categories.filter(
              (c) => String(c.id) !== "*" && !/series|show|serial|episode|upcoming|trailer/i.test(String(c.title || ""))
            );

        if (movieOnly.length > 0 && (pages <= 1 || movieOnly.length >= Math.min(40, pages * 8) || fallbackCats.length === 0)) {
          items = movieOnly;
        } else if (fallbackCats.length > 0) {
          try {
            const catsToFetch = fallbackCats.slice(0, pages > 1 ? 4 : 1);
            const perCatPages = pages > 1 ? 2 : 1;
            const catBundles: Array<{ raw: Array<Record<string, unknown>>; total: number }> = [];
            for (let i = 0; i < catsToFetch.length; i += 2) {
              const chunk = catsToFetch.slice(i, i + 2);
              const chunkRes = await Promise.all(
                chunk.map((mc) =>
                  fetchOrderedPages("vod", String(mc.id), page, perCatPages, "").catch(() => ({ raw: [] as Array<Record<string, unknown>>, total: 0 }))
                )
              );
              catBundles.push(...chunkRes);
            }
            const combined: VodItem[] = [...movieOnly];
            const seenVod = new Set(combined.map((it) => it.id));
            let catTotalSum = 0;
            for (const cb of catBundles) {
              if (cb.total > 0) catTotalSum += cb.total;
              for (let idx = 0; idx < cb.raw.length; idx++) {
                const mapped = mapRawItem(cb.raw[idx], idx, catMap, false);
                if (!mapped.isSeries && !seenVod.has(mapped.id)) {
                  seenVod.add(mapped.id);
                  combined.push(mapped);
                }
              }
            }
            if (combined.length > 0) {
              items = combined;
              totalItems = Math.max(totalItems, catTotalSum, combined.length);
            } else if (movieOnly.length > 0) {
              items = movieOnly;
            }
          } catch (err) {
            logger?.warn("vod_movie_category_fallback_failed", { error: err instanceof Error ? err.message : String(err) });
            if (movieOnly.length > 0) items = movieOnly;
          }
        }
      }

      // Many Stalker portals (e.g. Ditto, Fusion, Jiobe) store TV series inside type=vod with is_series=1
      if (opts.type === "series" && items.length === 0) {
        try {
          const vodCats = await getVodCategories(env, ctx, portal, portalKey, token, proxyOpts, "vod", Boolean(opts.bypass), logger).catch(() => [] as VodCategory[]);
          const vCatMap = new Map<string, string>();
          for (const c of vodCats) vCatMap.set(String(c.id), c.title || "Series");

          const seriesCat = category === "*" && !search
            ? vodCats.find((c) => String(c.id) !== "*" && /series|show|serial/i.test(String(c.title || "")))
            : undefined;
          const targetCat = seriesCat ? String(seriesCat.id) : category;

          const vodPage = await fetchOrderedPages("vod", targetCat, page, pages, search);
          const seriesLike = seriesCat
            ? vodPage.raw
            : vodPage.raw.filter(
                (it) => it.is_series === 1 || it.is_series === "1" || /series|show|serial/i.test(String(vCatMap.get(String(it.category_id || "")) || ""))
              );
          if (seriesLike.length > 0) {
            effectiveCategories = vodCats.length > 0 ? vodCats : categories;
            items = seriesLike.map((item, idx) => mapRawItem(item, idx, vCatMap, true));
            totalItems = vodPage.total || items.length;
          }
        } catch (err) {
          logger?.warn("series_vod_fallback_failed", { error: err instanceof Error ? err.message : String(err) });
        }
      }

      return { items, categories: effectiveCategories, totalItems };
    },
    (bundle) => bundle.items.length > 0
  );

  return { ...res.value, page, cached: res.hit };
}

export async function getSeriesEpisodes(
  env: AppEnv,
  ctx: ExecutionContext | null,
  portal: PortalConfig,
  token: string,
  proxyOpts: ProxyFetchOptions,
  seriesItem: VodItem,
  logger?: RequestLogger
): Promise<SeriesEpisode[]> {
  // Stalker portals store seasons/episodes via get_ordered_list with movie_id (under either type=series or type=vod)
  const episodes: SeriesEpisode[] = [];
  let apiType: "series" | "vod" = "series";
  let seasons: Array<Record<string, unknown>> = [];

  for (const candidateType of ["series", "vod"] as const) {
    try {
      const seasonsApi = await stalkerGetJson<{ data?: Array<Record<string, unknown>> }>(
        env,
        ctx,
        portal,
        `type=${candidateType}&action=get_ordered_list&movie_id=${encodeURIComponent(seriesItem.id)}&season_id=0&episode_id=0&p=1&JsHttpRequest=1-xml`,
        token,
        proxyOpts,
        logger
      );
      const list = Array.isArray(seasonsApi.data.js?.data) ? seasonsApi.data.js!.data : [];
      if (list.length > 0) {
        apiType = candidateType;
        seasons = list;
        break;
      }
    } catch (err) {
      logger?.warn("series_seasons_attempt_failed", {
        type: candidateType,
        seriesId: seriesItem.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  for (const season of seasons.slice(0, 12)) {
    const seasonId = String(season.id || "0");
    const seasonName = String(season.name || `Season ${seasonId}`);
    const seasonNumMatch = seasonName.match(/(\d+)/);
    const seasonNumber = seasonNumMatch ? Number.parseInt(seasonNumMatch[1], 10) : 1;

    const epSeries = Array.isArray(season.series) ? season.series : [];
    if (epSeries.length > 0 && season.cmd) {
      for (const epNum of epSeries) {
        const n = Number(epNum) || 1;
        episodes.push({
          id: `${seriesItem.id}:${seasonId}:${n}`,
          seriesNumber: n,
          seasonNumber,
          name: `${seriesItem.name} S${String(seasonNumber).padStart(2, "0")}E${String(n).padStart(2, "0")}`,
          cmd: String(season.cmd),
          categoryId: seriesItem.categoryId,
          groupTitle: `Series | ${seriesItem.groupTitle}`,
          logo: seriesItem.logo,
        });
      }
      continue;
    }

    // Direct episode entry (some type=vod portals return episodes directly instead of season containers)
    if (season.cmd && (season.series_number !== undefined || season.is_series === 0)) {
      const n = Number(season.series_number ?? episodes.length + 1) || episodes.length + 1;
      episodes.push({
        id: `${seriesItem.id}:${seasonId}:${n}`,
        seriesNumber: n,
        seasonNumber,
        name: `${seriesItem.name} S${String(seasonNumber).padStart(2, "0")}E${String(n).padStart(2, "0")}${season.name ? ` - ${String(season.name)}` : ""}`,
        cmd: String(season.cmd),
        categoryId: seriesItem.categoryId,
        groupTitle: `Series | ${seriesItem.groupTitle}`,
        logo: seriesItem.logo,
      });
      continue;
    }

    // Fallback: query episodes for this season
    try {
      const epsApi = await stalkerGetJson<{ data?: Array<Record<string, unknown>> }>(
        env,
        ctx,
        portal,
        `type=${apiType}&action=get_ordered_list&movie_id=${encodeURIComponent(seriesItem.id)}&season_id=${encodeURIComponent(seasonId)}&p=1&JsHttpRequest=1-xml`,
        token,
        proxyOpts,
        logger
      );
      const eps = Array.isArray(epsApi.data.js?.data) ? epsApi.data.js!.data : [];
      eps.forEach((ep, idx) => {
        const n = Number(ep.series_number ?? idx + 1) || idx + 1;
        const fallbackCmd =
          String(ep.cmd || season.cmd || seriesItem.cmd || "").trim() ||
          (seasonId && seasonId !== "0" ? `/media/file_${seasonId}.mpg` : "");
        episodes.push({
          id: `${seriesItem.id}:${seasonId}:${n}`,
          seriesNumber: n,
          seasonNumber,
          name: `${seriesItem.name} S${String(seasonNumber).padStart(2, "0")}E${String(n).padStart(2, "0")}${ep.name ? ` - ${String(ep.name)}` : ""}`,
          cmd: fallbackCmd,
          categoryId: seriesItem.categoryId,
          groupTitle: `Series | ${seriesItem.groupTitle}`,
          logo: seriesItem.logo,
        });
      });
    } catch (err) {
      logger?.warn("season_episodes_fetch_failed", {
        seriesId: seriesItem.id,
        seasonId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return episodes;
}

function resolveReturnedStreamUrl(portal: PortalConfig, rawCmd: string): string {
  const cleaned = rawCmd.replace(/^ffmpeg\s+/i, "").replace(/^ffrt\d?\s+/i, "").trim();
  if (!cleaned) return "";
  if (/^https?:\/\//i.test(cleaned)) return cleaned;
  // Relative path returned by portal (e.g. /stream/vod/57237.mp4?token=...) — MUST resolve against portal origin, NEVER Worker origin!
  if (cleaned.startsWith("/")) {
    return `${portal.protocol}://${portal.host}${cleaned}`;
  }
  return cleaned;
}

export async function createStreamLink(
  env: AppEnv,
  ctx: ExecutionContext | null,
  portal: PortalConfig,
  token: string,
  proxyOpts: ProxyFetchOptions,
  opts: { type: "itv" | "vod" | "series"; idOrCmd: string; episode?: number },
  logger?: RequestLogger
): Promise<string> {
  let cmd = opts.idOrCmd;
  if (opts.type === "itv" && !cmd.includes("://") && !cmd.startsWith("ffrt")) {
    cmd = `ffrt http://localhost/ch/${opts.idOrCmd}`;
  }

  const attempts: Array<{ type: "itv" | "vod" | "series"; cmd: string; episode?: number; minimal?: boolean }> = [
    { type: opts.type, cmd, episode: opts.episode },
  ];
  const seenAttempts = new Set<string>([`${opts.type}|${cmd}|${opts.episode ?? ""}|0`]);
  const addAttempt = (type: "itv" | "vod" | "series", c: string, episode?: number, minimal = false) => {
    const key = `${type}|${c}|${episode ?? ""}|${minimal ? 1 : 0}`;
    if (!c || seenAttempts.has(key)) return;
    seenAttempts.add(key);
    attempts.push({ type, cmd: c, episode, minimal });
  };

  if (opts.type === "series") {
    // Many Stalker portals require type=vod for series create_link calls!
    addAttempt("vod", cmd, opts.episode);
    addAttempt(opts.type, cmd, opts.episode, true);
    addAttempt("vod", cmd, opts.episode, true);
  } else if (opts.type === "vod") {
    if (!opts.episode && /\.mpg$/i.test(cmd)) {
      // Portals like Ditto return invalid "?token=..." for series stored in VOD unless &series=1 is passed
      addAttempt("vod", cmd, 1);
    }
    addAttempt("vod", cmd, opts.episode, true);
  }

  // Some Ministra/Stalker portals (e.g. Fusion/gk) list "/media/<id>.mpg" but require "/media/file_<id>.mpg" in create_link
  const mediaIdMatch = cmd.match(/^\/media\/(\d+)\.mpg$/i);
  if (mediaIdMatch) {
    const fileCmd = `/media/file_${mediaIdMatch[1]}.mpg`;
    addAttempt("vod", fileCmd, opts.episode);
    addAttempt("vod", fileCmd, opts.episode, true);
    if (opts.type === "series") {
      addAttempt("series", fileCmd, opts.episode);
    } else if (!opts.episode) {
      addAttempt("vod", fileCmd, 1);
    }
  } else if ((opts.type === "vod" || opts.type === "series") && /^\d+$/.test(cmd.trim())) {
    const idNum = cmd.trim();
    addAttempt("vod", `/media/file_${idNum}.mpg`, opts.episode);
    addAttempt("vod", `/media/${idNum}.mpg`, opts.episode);
    addAttempt("vod", `/media/file_${idNum}.mpg`, opts.episode, true);
  }

  let lastErr: unknown = null;
  const authFailedCmds = new Set<string>();
  for (const attempt of attempts) {
    if (authFailedCmds.has(`${attempt.type}|${attempt.cmd}`)) continue;
    const epParam = attempt.episode ? `&series=${attempt.episode}` : "";
    const extra = attempt.type === "itv" || attempt.minimal ? "" : "&forced_storage=0&disable_ad=0&download=0";
    const query = `type=${attempt.type}&action=create_link&cmd=${encodeURIComponent(attempt.cmd)}${epParam}${extra}&JsHttpRequest=1-xml`;
    try {
      const api = await stalkerGetJson<{ cmd?: string; url?: string; link?: string; stream?: string }>(
        env,
        ctx,
        portal,
        query,
        token,
        proxyOpts,
        logger
      );
      const jsObj = (api.data.js && typeof api.data.js === "object") ? api.data.js : {};
      const raw = String(jsObj.cmd || jsObj.url || jsObj.link || jsObj.stream || "").trim();
      if (raw) {
        const resolved = resolveReturnedStreamUrl(portal, raw);
        // Only accept valid http(s) URLs; skip malformed portal replies like "?token=..." so fallback attempts can run
        if (/^https?:\/\//i.test(resolved)) {
          return resolved;
        }
        logger?.warn("create_link_invalid_url_skipped", {
          type: attempt.type,
          cmd: attempt.cmd,
          episode: attempt.episode,
          raw: raw.slice(0, 80),
        });
      } else {
        logger?.warn("create_link_empty_response", {
          type: attempt.type,
          cmd: attempt.cmd,
          episode: attempt.episode,
          jsKeys: Object.keys(jsObj).slice(0, 8).join(","),
        });
      }
    } catch (err) {
      lastErr = err;
      const errMsg = err instanceof Error ? err.message : String(err);
      if (/authorization failed/i.test(errMsg)) {
        authFailedCmds.add(`${attempt.type}|${attempt.cmd}`);
      }
      logger?.warn("create_link_attempt_failed", {
        type: attempt.type,
        cmd: attempt.cmd,
        episode: attempt.episode,
        error: errMsg,
      });
    }
  }

  if (lastErr) throw lastErr;
  return "";
}

function formatXtreamTimeshiftDate(utcSec: number): string {
  const d = new Date(utcSec * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}:${pad(d.getUTCHours())}-${pad(d.getUTCMinutes())}`;
}

export function buildCatchupUrlCandidates(
  liveUrl: string,
  utc: number,
  lutc: number,
  durationSec = 3600
): string[] {
  const out: string[] = [];
  const pushUnique = (u: string) => {
    if (u && !out.includes(u)) out.push(u);
  };

  let parsed: URL;
  try {
    parsed = new URL(liveUrl);
  } catch {
    return out;
  }

  // 1. Xtream / XUI upstream: http://host:port/live/user/pass/123.ts -> /timeshift/user/pass/60/YYYY-MM-DD:HH-mm/123.ts
  const xtMatch = parsed.pathname.match(/^\/(?:live\/)?([^/]+)\/([^/]+)\/(\d+)(\.(?:ts|m3u8))?$/i);
  if (xtMatch && !parsed.searchParams.has("token")) {
    const [, user, pass, id, ext = ".ts"] = xtMatch;
    const durMin = Math.max(1, Math.round(durationSec / 60));
    const startStr = formatXtreamTimeshiftDate(utc);
    const tsUrl = new URL(parsed.toString());
    tsUrl.pathname = `/timeshift/${user}/${pass}/${durMin}/${startStr}/${id}${ext}`;
    pushUnique(tsUrl.toString());
    if (ext.toLowerCase() !== ".m3u8") {
      const m3uUrl = new URL(parsed.toString());
      m3uUrl.pathname = `/timeshift/${user}/${pass}/${durMin}/${startStr}/${id}.m3u8`;
      pushUnique(m3uUrl.toString());
    }
  }

  // 2. Flussonic archive URLs: .../index.m3u8 -> timeshift_abs-<utc>, archive-<utc>-<dur>, mono-<utc>-<dur>, index-<utc>-<dur>
  if (/\/(index|mono|video)\.m3u8$/i.test(parsed.pathname)) {
    const safeDur = Math.max(60, Math.floor(durationSec));
    const absUrl = new URL(parsed.toString());
    absUrl.pathname = absUrl.pathname.replace(/\/(index|mono|video)\.m3u8$/i, `/timeshift_abs-${utc}.m3u8`);
    pushUnique(absUrl.toString());

    const archiveUrl = new URL(parsed.toString());
    archiveUrl.pathname = archiveUrl.pathname.replace(/\/(index|mono|video)\.m3u8$/i, `/archive-${utc}-${safeDur}.m3u8`);
    pushUnique(archiveUrl.toString());

    const monoUrl = new URL(parsed.toString());
    monoUrl.pathname = monoUrl.pathname.replace(/\/(index|mono|video)\.m3u8$/i, `/mono-${utc}-${safeDur}.m3u8`);
    pushUnique(monoUrl.toString());

    const segUrl = new URL(parsed.toString());
    segUrl.pathname = segUrl.pathname.replace(/\/(index|mono|video)\.m3u8$/i, `/index-${utc}-${safeDur}.m3u8`);
    pushUnique(segUrl.toString());
  }

  // 3. Stalker / Ministra / Generic universal query timeshift
  const utcUrl = new URL(parsed.toString());
  utcUrl.searchParams.set("utc", String(utc));
  utcUrl.searchParams.set("lutc", String(lutc));
  if (durationSec > 0 && !utcUrl.searchParams.has("duration")) {
    utcUrl.searchParams.set("duration", String(durationSec));
  }
  pushUnique(utcUrl.toString());

  const tsParamUrl = new URL(parsed.toString());
  tsParamUrl.searchParams.set("timeshift", String(utc));
  pushUnique(tsParamUrl.toString());

  return out;
}

export function buildCatchupUrlFromLive(
  liveUrl: string,
  utc: number,
  lutc: number,
  durationSec = 3600
): string {
  return buildCatchupUrlCandidates(liveUrl, utc, lutc, durationSec)[0] || liveUrl;
}

function parseProgramTimestamp(rawTs: unknown, rawTimeStr: unknown): number {
  const n = Number(rawTs || 0);
  if (Number.isFinite(n) && n > 0) return n > 1e11 ? Math.floor(n / 1000) : Math.floor(n);
  if (typeof rawTimeStr === "string" && rawTimeStr.trim()) {
    const normalized = rawTimeStr.trim().replace(" ", "T");
    const parsed = Date.parse(normalized.endsWith("Z") || /[+-]\d{2}:?\d{2}$/.test(normalized) ? normalized : `${normalized}Z`);
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed / 1000);
  }
  return 0;
}

export async function createCatchupStreamCandidates(
  env: AppEnv,
  ctx: ExecutionContext | null,
  portal: PortalConfig,
  token: string,
  proxyOpts: ProxyFetchOptions,
  opts: {
    idOrCmd: string;
    utc: number;
    lutc?: number;
    duration?: number;
    epgId?: string;
    portalKey?: string;
    channelId?: string;
    skipLiveFallback?: boolean;
  },
  logger?: RequestLogger
): Promise<string[]> {
  const utc = Math.floor(opts.utc);
  const lutc = Math.floor(opts.lutc || Date.now() / 1000);
  const duration = Math.max(60, Math.floor(opts.duration || 3600));
  const candidates: string[] = [];
  const pushUnique = (u: string) => {
    if (u && !candidates.includes(u)) candidates.push(u);
  };

  let resolvedEpgId = opts.epgId;
  if (!resolvedEpgId && utc > 0) {
    try {
      const chLookup = opts.channelId || opts.idOrCmd;
      const targetDate = new Date(utc * 1000).toISOString().slice(0, 10);
      const epgList = await getShortEpg(env, ctx, portal, token, proxyOpts, chLookup, 40, logger, opts.portalKey, targetDate);
      const match = epgList.find((p) => {
        const st = parseProgramTimestamp(p.start_timestamp, p.time);
        const en = parseProgramTimestamp(p.stop_timestamp, p.time_to) || (st > 0 && p.duration ? st + Number(p.duration) : 0);
        const itemId = p.id || (p.real_id !== undefined ? String(p.real_id) : "");
        return Boolean(itemId) && st > 0 && en > 0 && utc >= st - 300 && utc <= en + 60;
      });
      if (match?.id) resolvedEpgId = String(match.id);
      else if (match?.real_id !== undefined) resolvedEpgId = String(match.real_id);
    } catch {
      // Non-fatal: continue to live-URL timeshift fallback
    }
  }

  // 1. Try Stalker tv_archive create_link if epgId is available
  let hasAuthoritativeArchive = false;
  if (resolvedEpgId) {
    const archiveCmds = [`auto /media/${resolvedEpgId}.mpg`, `/media/${resolvedEpgId}.mpg`];
    for (const cmd of archiveCmds) {
      try {
        const query = `type=tv_archive&action=create_link&cmd=${encodeURIComponent(cmd)}&series=&forced_storage=0&disable_ad=0&download=0&JsHttpRequest=1-xml`;
        const api = await stalkerGetJson<{ cmd?: string; url?: string; link?: string; stream?: string }>(
          env,
          ctx,
          portal,
          query,
          token,
          proxyOpts,
          logger
        );
        const jsObj = api.data.js && typeof api.data.js === "object" ? api.data.js : {};
        const raw = String(jsObj.cmd || jsObj.url || jsObj.link || jsObj.stream || "").trim();
        if (raw) {
          const resolved = resolveReturnedStreamUrl(portal, raw);
          if (/^https?:\/\//i.test(resolved)) {
            pushUnique(resolved);
            hasAuthoritativeArchive = true;
            if (opts.skipLiveFallback) break;
          }
        }
      } catch (err) {
        logger?.warn("tv_archive_create_link_failed", {
          epgId: resolvedEpgId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  // Skip extra createStreamLink round-trip when caller only needs the authoritative tv_archive redirect URL
  if (hasAuthoritativeArchive && opts.skipLiveFallback) {
    return candidates;
  }

  // 2. Fallback: create live stream link and generate all Xtream / Flussonic / utc timeshift candidates
  try {
    const liveUrl = await createStreamLink(
      env,
      ctx,
      portal,
      token,
      proxyOpts,
      { type: "itv", idOrCmd: opts.idOrCmd },
      logger
    );
    if (liveUrl) {
      for (const cu of buildCatchupUrlCandidates(liveUrl, utc, lutc, duration)) {
        pushUnique(cu);
      }
    }
  } catch (err) {
    logger?.warn("catchup_live_link_failed", {
      idOrCmd: opts.idOrCmd,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  return candidates;
}

export async function createCatchupStreamLink(
  env: AppEnv,
  ctx: ExecutionContext | null,
  portal: PortalConfig,
  token: string,
  proxyOpts: ProxyFetchOptions,
  opts: {
    idOrCmd: string;
    utc: number;
    lutc?: number;
    duration?: number;
    epgId?: string;
    portalKey?: string;
    channelId?: string;
    skipLiveFallback?: boolean;
  },
  logger?: RequestLogger
): Promise<string> {
  const candidates = await createCatchupStreamCandidates(env, ctx, portal, token, proxyOpts, opts, logger);
  return candidates[0] || "";
}

export async function getShortEpg(
  env: AppEnv,
  ctx: ExecutionContext | null,
  portal: PortalConfig,
  token: string,
  proxyOpts: ProxyFetchOptions,
  channelId: string,
  size = 10,
  logger?: RequestLogger,
  portalKey?: string,
  targetDate?: string
): Promise<EpgProgram[]> {
  const dateParam = targetDate && /^\d{4}-\d{2}-\d{2}$/.test(targetDate) ? targetDate : new Date().toISOString().slice(0, 10);
  const fetchEpg = async (): Promise<EpgProgram[]> => {
    const shortList = await stalkerGetJson<EpgProgram[]>(
      env,
      ctx,
      portal,
      `type=itv&action=get_short_epg&ch_id=${encodeURIComponent(channelId)}&size=${size}&JsHttpRequest=1-xml`,
      token,
      proxyOpts,
      logger
    )
      .then((api) => (Array.isArray(api.data.js) ? api.data.js : []))
      .catch(() => [] as EpgProgram[]);

    const nowSec = Math.floor(Date.now() / 1000);
    const todayStr = new Date().toISOString().slice(0, 10);
    const hasPast = shortList.some((p) => Number(p.stop_timestamp || 0) > 0 && Number(p.stop_timestamp || 0) < nowSec);
    if (shortList.length > 0 && hasPast && dateParam === todayStr) {
      return shortList;
    }

    // Fallback/enrichment: fetch target date's EPG table (many portals only return past archived shows here)
    try {
      const tableApi = await stalkerGetJson<{ data?: EpgProgram[] } | EpgProgram[]>(
        env,
        ctx,
        portal,
        `type=epg&action=get_simple_data_table&ch_id=${encodeURIComponent(channelId)}&date=${dateParam}&p=1&JsHttpRequest=1-xml`,
        token,
        proxyOpts,
        logger
      );
      const rawJs = tableApi.data.js;
      const tableList = Array.isArray(rawJs)
        ? rawJs
        : rawJs && typeof rawJs === "object" && Array.isArray(rawJs.data)
          ? rawJs.data
          : [];
      if (tableList.length > 0) {
        const merged = [...tableList];
        const seen = new Set(merged.map((p) => `${p.start_timestamp || p.time}|${p.name}`));
        for (const p of shortList) {
          const k = `${p.start_timestamp || p.time}|${p.name}`;
          if (!seen.has(k)) {
            seen.add(k);
            merged.push(p);
          }
        }
        return merged;
      }
    } catch {
      // Ignore if portal doesn't support get_simple_data_table
    }

    return shortList;
  };

  if (portalKey) {
    const key = `${portalCachePrefix(portalKey)}epg:${channelId}:${size}:${dateParam}`;
    const res = await withJsonCache<EpgProgram[]>(env, ctx, key, 120, false, fetchEpg, (arr) => arr.length > 0);
    return res.value;
  }
  return fetchEpg();
}

export interface PortalFeatureReport {
  portalId: string;
  portalName: string;
  host: string;
  ok: boolean;
  error?: string;
  channelsError?: string;
  vodError?: string;
  seriesError?: string;
  epgError?: string;
  catchupError?: string;
  channels: { total: number; archiveEnabled: number };
  epg: { working: boolean; sampleCount: number; pastShowsCount: number };
  vod: { working: boolean; categories: number; totalItems: number; fetchedSample: number };
  series: { working: boolean; categories: number; totalItems: number };
  catchup: { mode: "tv_archive" | "timeshift" | "none"; testedUrl?: string };
}

export async function analyzePortalFeatures(
  env: AppEnv,
  ctx: ExecutionContext | null,
  portal: PortalConfig,
  portalKey: string,
  proxyOpts: ProxyFetchOptions,
  logger?: RequestLogger
): Promise<PortalFeatureReport> {
  const report: PortalFeatureReport = {
    portalId: portal.id,
    portalName: portal.name,
    host: portal.host,
    ok: false,
    channels: { total: 0, archiveEnabled: 0 },
    epg: { working: false, sampleCount: 0, pastShowsCount: 0 },
    vod: { working: false, categories: 0, totalItems: 0, fetchedSample: 0 },
    series: { working: false, categories: 0, totalItems: 0 },
    catchup: { mode: "none" },
  };

  try {
    const session = await getSession(env, ctx, portal, portalKey, proxyOpts, false, logger);

    // Run sequentially to stay well under per-portal rate limits and Cloudflare subrequest budgets
    let chBundle: { channels: Channel[]; genres: Genre[]; cached: boolean } = {
      channels: [],
      genres: [],
      cached: false,
    };
    try {
      chBundle = await getChannels(env, ctx, portal, portalKey, session.token, proxyOpts, false, logger);
    } catch (err) {
      report.channelsError = err instanceof Error ? err.message : String(err);
    }

    let vodRes: { items: VodItem[]; categories: VodCategory[]; totalItems: number; page: number; cached: boolean } = {
      items: [],
      categories: [],
      totalItems: 0,
      page: 1,
      cached: false,
    };
    try {
      vodRes = await getVodList(env, ctx, portal, portalKey, session.token, proxyOpts, { type: "vod", category: "*", page: 1, pages: 1 }, logger);
    } catch (err) {
      report.vodError = err instanceof Error ? err.message : String(err);
    }

    let seriesRes: { items: VodItem[]; categories: VodCategory[]; totalItems: number; page: number; cached: boolean } = {
      items: [],
      categories: [],
      totalItems: 0,
      page: 1,
      cached: false,
    };
    try {
      seriesRes = await getVodList(env, ctx, portal, portalKey, session.token, proxyOpts, { type: "series", category: "*", page: 1, pages: 1 }, logger);
    } catch (err) {
      report.seriesError = err instanceof Error ? err.message : String(err);
    }

    const archiveChs = chBundle.channels.filter((c) => c.archive);
    report.channels = { total: chBundle.channels.length, archiveEnabled: archiveChs.length };
    report.vod = {
      working: vodRes.items.length > 0,
      categories: vodRes.categories.length,
      totalItems: vodRes.totalItems,
      fetchedSample: vodRes.items.length,
    };
    report.series = {
      working: seriesRes.items.length > 0,
      categories: seriesRes.categories.length,
      totalItems: seriesRes.totalItems,
    };

    const probeCh = archiveChs[0] || chBundle.channels[0];
    if (probeCh) {
      let epg: EpgProgram[] = [];
      try {
        epg = await getShortEpg(env, ctx, portal, session.token, proxyOpts, probeCh.id, 30, logger, portalKey);
      } catch (err) {
        report.epgError = err instanceof Error ? err.message : String(err);
      }
      const nowSec = Math.floor(Date.now() / 1000);
      const past = epg.filter((p) => {
        const stopTs = parseProgramTimestamp(p.stop_timestamp, p.time_to);
        return stopTs > 0 && stopTs < nowSec;
      });
      report.epg = { working: epg.length > 0, sampleCount: epg.length, pastShowsCount: past.length };

      if (archiveChs.length > 0 || past.length > 0) {
        const testUtc = past[0] ? parseProgramTimestamp(past[0].start_timestamp, past[0].time) || nowSec - 3600 : nowSec - 3600;
        const testEpgId = past[0]?.id ? String(past[0].id) : past[0]?.real_id !== undefined ? String(past[0].real_id) : undefined;
        try {
          const cuUrl = await createCatchupStreamLink(
            env,
            ctx,
            portal,
            session.token,
            proxyOpts,
            { idOrCmd: probeCh.streamId, utc: testUtc, duration: 1800, epgId: testEpgId, portalKey, channelId: probeCh.id, skipLiveFallback: true },
            logger
          );
          if (cuUrl) {
            report.catchup = {
              mode: testEpgId && !cuUrl.includes("utc=") ? "tv_archive" : "timeshift",
              testedUrl: cuUrl.slice(0, 120),
            };
          }
        } catch (err) {
          report.catchupError = err instanceof Error ? err.message : String(err);
        }
      }
    }

    report.ok = chBundle.channels.length > 0 || vodRes.items.length > 0;
    return report;
  } catch (err) {
    report.error = err instanceof Error ? err.message : String(err);
    return report;
  }
}

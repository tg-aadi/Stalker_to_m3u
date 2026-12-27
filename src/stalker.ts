import { cacheDelete, cacheGetJson, cachePutJson, portalCachePrefix, withJsonCache } from "./cache";
import { parseIntEnv } from "./config";
import { generateHardwareVersions } from "./crypto";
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
  VodCategory,
  VodItem,
} from "./types";

/**
 * Common Stalker/Ministra API endpoints across IPTV providers.
 */
export const CANDIDATE_API_PATHS = [
  "/stalker_portal/server/load.php",
  "/portal.php",
  "/server/load.php",
  "/c/server/load.php",
];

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

export function buildStalkerHeaders(portal: PortalConfig, token = "", apiPath?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Cookie: `mac=${portal.mac}; stb_lang=en; timezone=GMT`,
    Referer: portalReferer(portal, apiPath),
    "User-Agent": portal.userAgent,
    "X-User-Agent": `Model: ${portal.stbType}; Link: WiFi`,
    Accept: "application/json, text/javascript, */*; q=0.01",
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
  apiPathOverride?: string
): Promise<{ data: StalkerJsonResponse<T>; usedProxy: string | null; status: number; apiPath: string }> {
  const apiPath = apiPathOverride || portal.apiPath || CANDIDATE_API_PATHS[0];
  const url = `${portalApiUrl(portal, apiPath)}?${query}`;
  const res = await proxyFetch(
    env,
    ctx,
    url,
    { headers: buildStalkerHeaders(portal, token, apiPath) },
    proxyOpts,
    logger
  );
  if (!res.response.ok) {
    throw new Error(`Stalker API HTTP ${res.response.status} ${res.response.statusText}`);
  }
  const text = await res.response.text();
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
  const { hwVersion, hwVersion2 } = await generateHardwareVersions(portal.mac, portal.serial);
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

  // Step 1: initial handshake with automatic API-path detection
  let hs1: Awaited<ReturnType<typeof stalkerGetJson<{ token?: string }>>> | null = null;
  let activeApiPath = pathCandidates[0];
  let lastError = "Portal handshake did not return an initial token";

  for (const candidate of pathCandidates) {
    try {
      const attempt = await stalkerGetJson<{ token?: string }>(
        env,
        ctx,
        portal,
        "type=stb&action=handshake&token=&JsHttpRequest=1-xml",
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
        break;
      }
      lastError = `Portal handshake returned empty token on ${candidate}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      logger?.warn("handshake_path_attempt_failed", { apiPath: candidate, error: lastError });
    }
  }

  if (!hs1 || !hs1.data.js?.token) {
    throw new Error(lastError);
  }
  const initialToken = hs1.data.js.token;

  // Step 2: get_profile (authenticate STB)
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
    `&num_banks=2&sn=${encodeURIComponent(portal.serial)}` +
    `&stb_type=${encodeURIComponent(portal.stbType)}&client_type=STB&image_version=218&video_out=hdmi` +
    `&device_id=${encodeURIComponent(portal.deviceId)}&device_id2=${encodeURIComponent(portal.deviceId2)}` +
    `&signature=&auth_second_step=1&hw_version=${encodeURIComponent(hwVersion)}` +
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

  // Step 3: optional second handshake WITH Bearer token; keep initialToken if portal rejects or omits rotation
  let finalToken = initialToken;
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
  const key = `${portalCachePrefix(portalKey)}session`;
  const result = await withJsonCache<StalkerSession>(
    env,
    ctx,
    key,
    ttl,
    forceRefresh,
    () => createFreshSession(env, ctx, portal, proxyOpts, logger),
    (s) => Boolean(s.token)
  );
  return { ...result.value, cached: result.hit };
}

export async function invalidateSession(env: AppEnv, portalKey: string): Promise<void> {
  await cacheDelete(env, `${portalCachePrefix(portalKey)}session`);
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
  const cacheKey = `${portalCachePrefix(portalKey)}channels`;

  const res = await withJsonCache<{ channels: Channel[]; genres: Genre[] }>(
    env,
    ctx,
    cacheKey,
    ttl,
    bypass,
    async () => {
      const [channelsApi, genresResult] = await Promise.all([
        stalkerGetJson<{ data?: Array<Record<string, unknown>> }>(
          env,
          ctx,
          portal,
          "type=itv&action=get_all_channels&JsHttpRequest=1-xml",
          token,
          proxyOpts,
          logger
        ),
        getGenres(env, ctx, portal, portalKey, token, proxyOpts, bypass, logger),
      ]);

      const groupMap = new Map<string, string>();
      for (const g of genresResult.genres) {
        groupMap.set(String(g.id), g.title || "Other");
      }

      const rawItems = Array.isArray(channelsApi.data.js?.data) ? channelsApi.data.js!.data : [];
      const channels: Channel[] = rawItems.map((item, idx) => {
        const id = String(item.id ?? idx + 1);
        const name = String(item.name || "Unknown");
        const cmd = String(item.cmd || "");
        const genreId = String(item.tv_genre_id || "");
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
          archive: item.enable_tv_archive === 1 || item.enable_tv_archive === "1",
        };
      });

      return { channels, genres: genresResult.genres };
    },
    (bundle) => bundle.channels.length > 0
  );

  return { channels: res.value.channels, genres: res.value.genres, cached: res.hit };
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
  opts: { type: "vod" | "series"; category?: string; page?: number; search?: string; bypass?: boolean },
  logger?: RequestLogger
): Promise<{ items: VodItem[]; categories: VodCategory[]; totalItems: number; page: number; cached: boolean }> {
  const page = Math.max(1, opts.page ?? 1);
  const category = opts.category || "*";
  const search = (opts.search || "").trim();
  const ttl = parseIntEnv(env.VOD_CACHE_TTL, 1800, 60);
  const cacheKey = `${portalCachePrefix(portalKey)}${opts.type}:list:${category}:p${page}:${search.toLowerCase()}`;

  const res = await withJsonCache<{ items: VodItem[]; categories: VodCategory[]; totalItems: number }>(
    env,
    ctx,
    cacheKey,
    ttl,
    Boolean(opts.bypass),
    async () => {
      const [categories, listApi] = await Promise.all([
        getVodCategories(env, ctx, portal, portalKey, token, proxyOpts, opts.type, Boolean(opts.bypass), logger),
        stalkerGetJson<{ data?: Array<Record<string, unknown>>; total_items?: number | string }>(
          env,
          ctx,
          portal,
          `type=${opts.type}&action=get_ordered_list&category=${encodeURIComponent(category)}&p=${page}&search=${encodeURIComponent(search)}&sortby=added&JsHttpRequest=1-xml`,
          token,
          proxyOpts,
          logger
        ),
      ]);

      const catMap = new Map<string, string>();
      for (const c of categories) {
        catMap.set(String(c.id), c.title || (opts.type === "series" ? "Series" : "Movies"));
      }

      const rawItems = Array.isArray(listApi.data.js?.data) ? listApi.data.js!.data : [];
      const items: VodItem[] = rawItems.map((item, idx) => {
        const catId = String(item.category_id || "");
        const name = String(item.name || item.o_name || "Untitled");
        return {
          id: String(item.id ?? idx + 1),
          name,
          cmd: String(item.cmd || ""),
          categoryId: catId,
          groupTitle: catMap.get(catId) || (opts.type === "series" ? "Series" : "VOD"),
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
          isSeries: opts.type === "series" || item.is_series === 1 || item.is_series === "1",
        };
      });

      const totalItems = Number(listApi.data.js?.total_items ?? items.length) || items.length;
      return { items, categories, totalItems };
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
  // Stalker portals store seasons/episodes via get_ordered_list with movie_id
  const episodes: SeriesEpisode[] = [];
  const seasonsApi = await stalkerGetJson<{ data?: Array<Record<string, unknown>> }>(
    env,
    ctx,
    portal,
    `type=series&action=get_ordered_list&movie_id=${encodeURIComponent(seriesItem.id)}&season_id=0&episode_id=0&p=1&JsHttpRequest=1-xml`,
    token,
    proxyOpts,
    logger
  );
  const seasons = Array.isArray(seasonsApi.data.js?.data) ? seasonsApi.data.js!.data : [];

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

    // Fallback: query episodes for this season
    try {
      const epsApi = await stalkerGetJson<{ data?: Array<Record<string, unknown>> }>(
        env,
        ctx,
        portal,
        `type=series&action=get_ordered_list&movie_id=${encodeURIComponent(seriesItem.id)}&season_id=${encodeURIComponent(seasonId)}&p=1&JsHttpRequest=1-xml`,
        token,
        proxyOpts,
        logger
      );
      const eps = Array.isArray(epsApi.data.js?.data) ? epsApi.data.js!.data : [];
      eps.forEach((ep, idx) => {
        const n = Number(ep.series_number ?? idx + 1) || idx + 1;
        episodes.push({
          id: `${seriesItem.id}:${seasonId}:${n}`,
          seriesNumber: n,
          seasonNumber,
          name: `${seriesItem.name} S${String(seasonNumber).padStart(2, "0")}E${String(n).padStart(2, "0")}${ep.name ? ` - ${String(ep.name)}` : ""}`,
          cmd: String(ep.cmd || season.cmd || ""),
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
  const epParam = opts.episode ? `&series=${opts.episode}` : "";
  const query = `type=${opts.type}&action=create_link&cmd=${encodeURIComponent(cmd)}${epParam}&JsHttpRequest=1-xml`;

  const api = await stalkerGetJson<{ cmd?: string }>(
    env,
    ctx,
    portal,
    query,
    token,
    proxyOpts,
    logger
  );
  const raw = (api.data.js?.cmd || "").trim();
  if (!raw) return "";
  // Strip ffmpeg/ffrt command prefixes returned by Stalker portals
  return raw.replace(/^ffmpeg\s+/i, "").replace(/^ffrt\d?\s+/i, "").trim();
}

export async function getShortEpg(
  env: AppEnv,
  ctx: ExecutionContext | null,
  portal: PortalConfig,
  token: string,
  proxyOpts: ProxyFetchOptions,
  channelId: string,
  size = 10,
  logger?: RequestLogger
): Promise<EpgProgram[]> {
  const api = await stalkerGetJson<EpgProgram[]>(
    env,
    ctx,
    portal,
    `type=itv&action=get_short_epg&ch_id=${encodeURIComponent(channelId)}&size=${size}&JsHttpRequest=1-xml`,
    token,
    proxyOpts,
    logger
  );
  return Array.isArray(api.data.js) ? api.data.js : [];
}

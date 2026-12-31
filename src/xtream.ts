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
} from "./stalker";
import { withCors } from "./stream";
import type { AppEnv, PortalConfig, VodItem } from "./types";

function xtreamJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: withCors({ "Content-Type": "application/json; charset=utf-8" }),
  });
}

function toUnixTimestamp(dateStr?: string): string {
  if (!dateStr) return String(Math.floor(Date.now() / 1000) + 365 * 86400);
  const parsed = Date.parse(dateStr);
  if (Number.isFinite(parsed) && parsed > 0) {
    return String(Math.floor(parsed / 1000));
  }
  return String(Math.floor(Date.now() / 1000) + 365 * 86400);
}

function toNumericId(raw: string, fallback: number): number {
  const digits = raw.replace(/\D+/g, "");
  if (digits) {
    const n = Number.parseInt(digits.slice(0, 9), 10);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return fallback;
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
  ctx: ExecutionContext,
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
  ctx.waitUntil(write);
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
  let limit = Number.parseInt(url.searchParams.get("limit") || "10", 10) || 10;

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
  const session = await getSession(env, ctx, portal, portalKey, proxyOpts, false, logger);

  if (!action) {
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
        timezone: "UTC",
        timestamp_now: nowSec,
        time_now: new Date(nowSec * 1000).toISOString().replace("T", " ").slice(0, 19),
        process: true,
      },
    });
  }

  if (action === "get_live_categories") {
    const bundle = await getChannels(env, ctx, portal, portalKey, session.token, proxyOpts, false, logger);
    const cats = bundle.genres.map((g) => ({
      category_id: String(g.id),
      category_name: g.title || "Other",
      parent_id: 0,
    }));
    return xtreamJson(cats);
  }

  if (action === "get_live_streams") {
    const bundle = await getChannels(env, ctx, portal, portalKey, session.token, proxyOpts, false, logger);
    const filtered = categoryId && categoryId !== "*" && categoryId !== "0"
      ? bundle.channels.filter((c) => c.genreId === categoryId)
      : bundle.channels;
    const liveMap: Record<string, string> = {};
    const streams = filtered.map((ch, idx) => {
      const sid = toNumericId(ch.streamId || ch.id, idx + 1);
      liveMap[String(sid)] = ch.streamId;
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
        tv_archive_duration: ch.archive ? (ch.archiveDuration || 7) : 0,
      };
    });
    await saveXtreamCmdMap(env, ctx, portalKey, "live", liveMap);
    return xtreamJson(streams);
  }

  if (action === "get_vod_categories") {
    const cats = await getVodCategories(env, ctx, portal, portalKey, session.token, proxyOpts, "vod", false, logger).catch(() => []);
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
    const vodRes = await getVodList(
      env,
      ctx,
      portal,
      portalKey,
      session.token,
      proxyOpts,
      { type: "vod", category: categoryId || "*", page: 1, pages: 15 },
      logger
    );
    const vodMap: Record<string, string> = {};
    const streams = vodRes.items.map((item, idx) => {
      const sid = toNumericId(item.id, idx + 1);
      vodMap[String(sid)] = item.cmd || item.id;
      return {
        num: idx + 1,
        name: item.year ? `${item.name} (${item.year})` : item.name,
        stream_type: "movie",
        stream_id: sid,
        stream_icon: item.logo || "",
        rating: item.rating || "",
        rating_5based: item.rating ? Math.min(5, Math.round((Number(item.rating) / 2) * 10) / 10) : 0,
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
    const vodRes = await getVodList(
      env,
      ctx,
      portal,
      portalKey,
      session.token,
      proxyOpts,
      { type: "vod", category: "*", page: 1, pages: 4 },
      logger
    );
    const match = vodRes.items.find((it) => String(toNumericId(it.id, 0)) === vodId || it.id === vodId);
    return xtreamJson({
      info: {
        movie_image: match?.logo || "",
        name: match?.name || `Movie ${vodId}`,
        releasedate: match?.year || "",
        plot: match?.description || "",
        director: match?.director || "",
        actors: match?.actors || "",
        genre: match?.genres || match?.groupTitle || "",
        rating: match?.rating || "",
        duration: match?.duration || "",
      },
      movie_data: {
        stream_id: toNumericId(vodId, 1),
        name: match?.name || `Movie ${vodId}`,
        container_extension: "mp4",
        category_id: match?.categoryId || "0",
      },
    });
  }

  if (action === "get_series_categories") {
    let cats = await getVodCategories(env, ctx, portal, portalKey, session.token, proxyOpts, "series", false, logger).catch(() => []);
    if (cats.length === 0) {
      const vodCats = await getVodCategories(env, ctx, portal, portalKey, session.token, proxyOpts, "vod", false, logger).catch(() => []);
      cats = vodCats.filter((c) => /series|show|serial/i.test(String(c.title || "")));
    }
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
    const seriesRes = await getVodList(
      env,
      ctx,
      portal,
      portalKey,
      session.token,
      proxyOpts,
      { type: "series", category: categoryId || "*", page: 1, pages: 3 },
      logger
    );
    const seriesMap: Record<string, string> = {};
    const list = seriesRes.items.map((item, idx) => {
      const sid = toNumericId(item.id, idx + 1);
      seriesMap[String(sid)] = JSON.stringify({ id: item.id, name: item.name, cmd: item.cmd || "" });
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
        rating_5based: item.rating ? Math.min(5, Math.round((Number(item.rating) / 2) * 10) / 10) : 0,
        category_id: item.categoryId || "0",
      };
    });
    await saveXtreamCmdMap(env, ctx, portalKey, "series", seriesMap);
    return xtreamJson(list);
  }

  if (action === "get_series_info") {
    const rawMeta = await lookupXtreamCmd(env, portalKey, "series", seriesId);
    let parsedMeta: { id?: string; name?: string; cmd?: string } = {};
    if (rawMeta) {
      try {
        parsedMeta = JSON.parse(rawMeta) as { id?: string; name?: string; cmd?: string };
      } catch {
        parsedMeta = {};
      }
    }
    const dummySeries: VodItem = {
      id: parsedMeta.id || seriesId,
      name: parsedMeta.name || `Series ${seriesId}`,
      cmd: parsedMeta.cmd || "",
      categoryId: "",
      groupTitle: "Series",
      logo: "",
      isSeries: true,
    };
    const episodes = await getSeriesEpisodes(env, ctx, portal, session.token, proxyOpts, dummySeries, logger);
    const epMap: Record<string, string> = {};
    const grouped: Record<string, Array<Record<string, unknown>>> = {};
    const seasonSet = new Set<number>();

    episodes.forEach((ep, idx) => {
      const sKey = String(ep.seasonNumber || 1);
      seasonSet.add(ep.seasonNumber || 1);
      const eid = String(toNumericId(`${seriesId}${String(ep.seasonNumber).padStart(2, "0")}${String(ep.seriesNumber).padStart(3, "0")}`, idx + 1));
      epMap[eid] = JSON.stringify({ cmd: ep.cmd, episode: ep.seriesNumber });
      if (!grouped[sKey]) grouped[sKey] = [];
      grouped[sKey].push({
        id: eid,
        episode_num: ep.seriesNumber,
        title: ep.name,
        container_extension: "mp4",
        info: { movie_image: ep.logo || "" },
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
        cover: "",
        plot: "",
      },
      episodes: grouped,
    });
  }

  if (action === "get_short_epg" || action === "get_simple_data_table") {
    const chId = (await lookupXtreamCmd(env, portalKey, "live", streamId)) || streamId;
    const epgSize = action === "get_simple_data_table" ? Math.max(limit, 40) : limit;
    const programs = await getShortEpg(env, ctx, portal, session.token, proxyOpts, chId, epgSize, logger, portalKey);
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
          title: btoa(unescape(encodeURIComponent(p.name || "Program"))),
          lang: "en",
          start: p.time || "",
          end: p.time_to || "",
          description: btoa(unescape(encodeURIComponent(p.descr || ""))),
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
  const session = await getSession(env, ctx, portal, portalKey, proxyOpts, false, logger);
  const bundle = await getChannels(env, ctx, portal, portalKey, session.token, proxyOpts, false, logger);
  const vodRes = await getVodList(
    env,
    ctx,
    portal,
    portalKey,
    session.token,
    proxyOpts,
    { type: "vod", category: "*", page: 1, pages: 3 },
    logger
  ).catch(() => ({ items: [] as VodItem[], cached: false }));

  const streamMode = (url.searchParams.get("stream_mode") || url.searchParams.get("mode") || env.DEFAULT_STREAM_MODE || "redirect") === "proxy"
    ? "proxy"
    : "redirect";

  const m3u = generateM3U({
    origin: url.origin,
    portal,
    profile: session.profile,
    accountInfo: session.accountInfo,
    clientIp: request.headers.get("CF-Connecting-IP") || "Unknown",
    usedProxy: session.usedProxy,
    cached: bundle.cached,
    channels: bundle.channels,
    vodItems: vodRes.items,
    options: {
      type: "all",
      streamMode,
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

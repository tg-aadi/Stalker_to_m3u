import type {
  Channel,
  PlaylistOptions,
  PortalConfig,
  SeriesEpisode,
  StalkerAccountInfo,
  StalkerProfile,
  VodItem,
} from "./types";

function escapeAttr(value: string): string {
  return value.replace(/[\r\n]+/g, " ").replace(/"/g, "'").trim();
}

function escapeTitle(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function splitTerms(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function buildQuerySuffix(opts: PlaylistOptions, portalId: string, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams();
  // Always pin every stream URL to its respective portal ID (prevents cross-portal mismatch in TiviMate)
  const resolvedPortal = opts.portalId || portalId;
  if (resolvedPortal && resolvedPortal !== "query") {
    params.set("portal", resolvedPortal);
  }
  if (opts.apiKey) params.set("key", opts.apiKey);
  if (opts.streamMode === "proxy") params.set("mode", "proxy");
  if (opts.useProxy === true) {
    params.set("proxy", "1");
    params.set("proxy_country", "IN");
  }
  if (opts.useProxy === false) params.set("proxy", "0");
  if (opts.userAgent) params.set("ua", opts.userAgent);
  if (opts.queryCreds) {
    for (const [k, v] of Object.entries(opts.queryCreds)) {
      if (v) params.set(k, v);
    }
  }
  for (const [k, v] of Object.entries(extra)) {
    if (v) params.set(k, v);
  }
  const str = params.toString();
  return str ? `?${str}` : "";
}

export function filterAndSortChannels(channels: Channel[], opts: PlaylistOptions): Channel[] {
  let result = channels;

  const includeGroups = splitTerms(opts.group);
  if (includeGroups.length > 0) {
    result = result.filter((c) => {
      const g = c.groupTitle.toLowerCase();
      return includeGroups.some((term) => g.includes(term));
    });
  }

  const excludeGroups = splitTerms(opts.excludeGroup);
  if (excludeGroups.length > 0) {
    result = result.filter((c) => {
      const g = c.groupTitle.toLowerCase();
      return !excludeGroups.some((term) => g.includes(term));
    });
  }

  if (opts.search?.trim()) {
    const q = opts.search.trim().toLowerCase();
    result = result.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.groupTitle.toLowerCase().includes(q) ||
        c.tvgId.toLowerCase().includes(q)
    );
  }

  if (opts.regex?.trim()) {
    try {
      const re = new RegExp(opts.regex.trim(), "i");
      result = result.filter((c) => re.test(c.name) || re.test(c.groupTitle));
    } catch {
      // Invalid regex is ignored rather than breaking playlist generation.
    }
  }

  if (opts.hdOnly) {
    result = result.filter((c) => Boolean(c.hd));
  }

  const sorted = [...result];
  switch (opts.sort) {
    case "name_asc":
      sorted.sort((a, b) => a.name.localeCompare(b.name));
      break;
    case "name_desc":
      sorted.sort((a, b) => b.name.localeCompare(a.name));
      break;
    case "group":
      sorted.sort((a, b) => a.groupTitle.localeCompare(b.groupTitle) || a.name.localeCompare(b.name));
      break;
    case "number":
      sorted.sort((a, b) => (Number(a.number) || 999999) - (Number(b.number) || 999999));
      break;
    default:
      break;
  }

  if (opts.limit && opts.limit > 0) {
    return sorted.slice(0, opts.limit);
  }
  return sorted;
}

export function filterAndSortVod(items: VodItem[], opts: PlaylistOptions): VodItem[] {
  let result = items;
  const includeGroups = splitTerms(opts.group);
  if (includeGroups.length > 0) {
    result = result.filter((v) => includeGroups.some((t) => v.groupTitle.toLowerCase().includes(t)));
  }
  const excludeGroups = splitTerms(opts.excludeGroup);
  if (excludeGroups.length > 0) {
    result = result.filter((v) => !excludeGroups.some((t) => v.groupTitle.toLowerCase().includes(t)));
  }
  if (opts.search?.trim()) {
    const q = opts.search.trim().toLowerCase();
    result = result.filter(
      (v) =>
        v.name.toLowerCase().includes(q) ||
        v.groupTitle.toLowerCase().includes(q) ||
        (v.genres || "").toLowerCase().includes(q)
    );
  }
  if (opts.regex?.trim()) {
    try {
      const re = new RegExp(opts.regex.trim(), "i");
      result = result.filter((v) => re.test(v.name) || re.test(v.groupTitle));
    } catch {
      // Ignore invalid regex.
    }
  }
  if (opts.hdOnly) {
    result = result.filter((v) => Boolean(v.hd));
  }

  const sorted = [...result];
  if (opts.sort === "name_asc") sorted.sort((a, b) => a.name.localeCompare(b.name));
  if (opts.sort === "name_desc") sorted.sort((a, b) => b.name.localeCompare(a.name));
  if (opts.sort === "group") sorted.sort((a, b) => a.groupTitle.localeCompare(b.groupTitle) || a.name.localeCompare(b.name));

  return opts.limit && opts.limit > 0 ? sorted.slice(0, opts.limit) : sorted;
}

export interface GenerateM3UInput {
  origin: string;
  portal: PortalConfig;
  profile: StalkerProfile;
  accountInfo: StalkerAccountInfo;
  clientIp: string;
  usedProxy?: string | null;
  cached?: boolean;
  channels?: Channel[];
  vodItems?: VodItem[];
  episodes?: SeriesEpisode[];
  options: PlaylistOptions;
}

export function generateM3U(input: GenerateM3UInput): string {
  const { origin, portal, profile, accountInfo, clientIp, usedProxy, cached, options } = input;
  const channels = input.channels ? filterAndSortChannels(input.channels, options) : [];
  const vodItems = input.vodItems ? filterAndSortVod(input.vodItems, options) : [];
  const episodes = input.episodes ?? [];

  const totalCount = channels.length + vodItems.length + episodes.length;
  const lines: string[] = [
    "#EXTM3U",
    `# Portal => ${portal.name} (${portal.host})`,
    `# Type => ${options.type.toUpperCase()} | Total Entries => ${totalCount}`,
    `# Delivery => ${options.streamMode.toUpperCase()} | Proxy => ${usedProxy || "DIRECT"} | Cache => ${cached ? "HIT" : "MISS"}`,
    `# Generated => ${new Date().toISOString()}`,
    "",
  ];

  // Info entries block
  if (options.includeInfo !== false) {
    const serverIp = profile.ip || "Unknown";
    const created = profile.created || "Unknown";
    const endDate = accountInfo.end_date || "Unknown";
    const tariff = accountInfo.tariff_plan || "Unknown";
    let maxOnline = "Unknown";
    if (profile.storages && typeof profile.storages === "object") {
      const first = Object.values(profile.storages)[0];
      if (first && first.max_online !== undefined) {
        maxOnline = String(first.max_online);
      }
    }

    const infoEntries: Array<[string, string]> = [
      ["Portal", `${portal.name} • ${portal.host}`],
      ["Server IP", serverIp],
      ["Your IP", clientIp],
      ["Created", created],
      ["Expires", endDate],
      ["Tariff Plan", tariff],
      ["Max Online", maxOnline],
      ["Mode", `${options.streamMode.toUpperCase()}${usedProxy ? ` • ${usedProxy}` : " • DIRECT"}`],
    ];

    const placeholderStream = `${origin}/info.m3u8`;
    for (const [label, value] of infoEntries) {
      lines.push(
        `#EXTINF:-1 tvg-name="${escapeAttr(label)}" group-title="Portal | Info",${escapeTitle(label)} • ${escapeTitle(value)}`
      );
      lines.push(placeholderStream);
    }
    lines.push("");
  }

  // Live TV channels
  const effectiveOpts: PlaylistOptions =
    portal.proxyMode === "proxy_only" && portal.preferredProxy && options.useProxy !== false
      ? { ...options, useProxy: true, proxyCountry: "IN" }
      : options;
  const strictExtra: Record<string, string> =
    portal.proxyMode === "proxy_only" && portal.preferredProxy && options.useProxy !== false
      ? { proxy: "only", proxy_country: "IN" }
      : {};
  const suffix = buildQuerySuffix(effectiveOpts, portal.id, strictExtra);
  const catchupJoin = suffix ? "&" : "?";
  for (const ch of channels) {
    const rawDays = ch.archiveDuration && ch.archiveDuration > 0 ? ch.archiveDuration : 7;
    const catchupDays = rawDays >= 24 ? Math.max(1, Math.min(30, Math.round(rawDays / 24))) : Math.min(30, rawDays);
    const chIdPart = ch.id ? `&ch_id=${encodeURIComponent(ch.id)}` : "";
    const catchupUrl = `${origin}/catchup/${encodeURIComponent(ch.streamId)}.m3u8${suffix}${catchupJoin}utc={utc}&lutc={lutc}&duration={duration}${chIdPart}`;
    const attrs = [
      `tvg-id="${escapeAttr(ch.tvgId)}"`,
      `tvg-name="${escapeAttr(ch.name)}"`,
      ch.logo ? `tvg-logo="${escapeAttr(ch.logo)}"` : "",
      ch.number ? `tvg-chno="${escapeAttr(ch.number)}"` : "",
      ch.archive ? `catchup="default" catchup-days="${catchupDays}" catchup-source="${escapeAttr(catchupUrl)}"` : "",
      `group-title="${escapeAttr(ch.groupTitle)}"`,
    ]
      .filter(Boolean)
      .join(" ");

    lines.push(`#EXTINF:-1 ${attrs},${escapeTitle(ch.name)}`);
    if (options.userAgent) {
      lines.push(`#EXTVLCOPT:http-user-agent=${escapeTitle(options.userAgent)}`);
    }
    lines.push(`${origin}/${encodeURIComponent(ch.streamId)}.m3u8${suffix}`);
  }

  // VOD Movies
  for (const item of vodItems) {
    const title = item.year ? `${item.name} (${item.year})` : item.name;
    const attrs = [
      `tvg-id="vod-${escapeAttr(item.id)}"`,
      `tvg-name="${escapeAttr(title)}"`,
      item.logo ? `tvg-logo="${escapeAttr(item.logo)}"` : "",
      `group-title="VOD | ${escapeAttr(item.groupTitle)}"`,
    ]
      .filter(Boolean)
      .join(" ");

    lines.push(`#EXTINF:-1 ${attrs},${escapeTitle(title)}`);
    if (options.userAgent) {
      lines.push(`#EXTVLCOPT:http-user-agent=${escapeTitle(options.userAgent)}`);
    }
    const vodSuffix = buildQuerySuffix(effectiveOpts, portal.id, { ...strictExtra, type: "vod", cmd: item.cmd || item.id });
    lines.push(`${origin}/stream/vod/${encodeURIComponent(item.id)}.mp4${vodSuffix}`);
  }

  // Series Episodes
  for (const ep of episodes) {
    const attrs = [
      `tvg-id="series-${escapeAttr(ep.id)}"`,
      `tvg-name="${escapeAttr(ep.name)}"`,
      ep.logo ? `tvg-logo="${escapeAttr(ep.logo)}"` : "",
      `group-title="${escapeAttr(ep.groupTitle)}"`,
    ]
      .filter(Boolean)
      .join(" ");

    lines.push(`#EXTINF:-1 ${attrs},${escapeTitle(ep.name)}`);
    if (options.userAgent) {
      lines.push(`#EXTVLCOPT:http-user-agent=${escapeTitle(options.userAgent)}`);
    }
    const epSuffix = buildQuerySuffix(effectiveOpts, portal.id, {
      ...strictExtra,
      type: "series",
      cmd: ep.cmd,
      episode: String(ep.seriesNumber),
    });
    lines.push(`${origin}/stream/series/${encodeURIComponent(ep.id)}.mp4${epSuffix}`);
  }

  return lines.join("\n");
}

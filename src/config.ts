import { cacheGetJson, cachePutJson } from "./cache";
import { sha256Hex, timingSafeEqualStrings } from "./crypto";
import { listPinnedProxies } from "./hits";
import type {
  AppEnv,
  ChannelSyncMode,
  PortalConfig,
  ProxyFetchOptions,
  ProxyMode,
  ProxyNode,
  ProxyProtocol,
  SafePortalSummary,
  StalkerUaProfile,
} from "./types";

const KV_PORTALS_KEY = "config:portals";

export function parseBool(value: string | boolean | undefined | null, fallback = false): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return fallback;
  const v = value.trim().toLowerCase();
  if (v === "true" || v === "1" || v === "yes" || v === "on") return true;
  if (v === "false" || v === "0" || v === "no" || v === "off") return false;
  return fallback;
}

export function parseIntEnv(value: string | undefined, fallback: number, min = 0): number {
  if (!value) return fallback;
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, n);
}

export function normalizeHost(raw: string): { host: string; protocol?: "http" | "https" } {
  let trimmed = raw.trim();
  let protocol: "http" | "https" | undefined;
  if (trimmed.toLowerCase().startsWith("https://")) {
    protocol = "https";
    trimmed = trimmed.slice(8);
  } else if (trimmed.toLowerCase().startsWith("http://")) {
    protocol = "http";
    trimmed = trimmed.slice(7);
  }
  trimmed = trimmed.split("/")[0].trim();
  return { host: trimmed, protocol };
}

export function normalizeMac(raw: string): string {
  return raw.trim().toUpperCase();
}

export function maskMac(mac: string): string {
  const parts = mac.split(":");
  if (parts.length === 6) {
    return `${parts[0]}:${parts[1]}:${parts[2]}:**:**:${parts[5]}`;
  }
  if (mac.length <= 4) return "****";
  return `${mac.slice(0, 2)}****${mac.slice(-2)}`;
}

export function isValidProtocol(value: string | undefined): value is ProxyProtocol {
  return value === "http" || value === "https" || value === "socks5" || value === "socks4";
}

function defaultUserAgent(env: AppEnv): string {
  return (
    env.DEFAULT_USER_AGENT ||
    "Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 2 rev: 250 Safari/533.3"
  );
}

function normalizePortalEntry(
  raw: Partial<PortalConfig> & { device_id?: string; device_id_2?: string; stb_type?: string; api_signature?: string; user_agent?: string },
  env: AppEnv,
  fallbackId: string
): PortalConfig | null {
  const rawHost = raw.host?.trim();
  const rawMac = raw.mac?.trim();
  if (!rawHost || !rawMac) return null;
  const { host, protocol: parsedProtocol } = normalizeHost(rawHost);
  if (!host) return null;

  const envProtocol = env.STALKER_PROTOCOL === "https" ? "https" : "http";
  const protocol: "http" | "https" =
    raw.protocol === "https" || raw.protocol === "http"
      ? raw.protocol
      : parsedProtocol ?? envProtocol;

  return {
    id: (raw.id || fallbackId).trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-") || fallbackId,
    name: (raw.name || host).trim(),
    host,
    protocol,
    mac: normalizeMac(rawMac),
    serial: (raw.serial || "").trim(),
    deviceId: (raw.deviceId || raw.device_id || "").trim(),
    deviceId2: (raw.deviceId2 || raw.device_id_2 || "").trim(),
    signature: raw.signature?.trim() || undefined,
    stbType: (raw.stbType || raw.stb_type || env.STALKER_STB_TYPE || "MAG250").trim().toUpperCase(),
    apiSignature: (raw.apiSignature || raw.api_signature || env.STALKER_API_SIGNATURE || "263").trim(),
    userAgent: (raw.userAgent || raw.user_agent || defaultUserAgent(env)).trim(),
    apiPath: raw.apiPath?.trim()
      ? (raw.apiPath.trim().startsWith("/") ? raw.apiPath.trim() : `/${raw.apiPath.trim()}`)
      : undefined,
    uaProfile: isValidUaProfile(raw.uaProfile) ? raw.uaProfile : undefined,
    linkType: raw.linkType === "Ethernet" || raw.linkType === "WiFi" ? raw.linkType : undefined,
    timezone: raw.timezone?.trim() || undefined,
    autoDeviceIds: typeof raw.autoDeviceIds === "boolean" ? raw.autoDeviceIds : true,
    usePost: typeof raw.usePost === "boolean" ? raw.usePost : false,
    skipSecondHandshake: typeof raw.skipSecondHandshake === "boolean" ? raw.skipSecondHandshake : false,
    channelSyncMode: isValidChannelSyncMode(raw.channelSyncMode) ? raw.channelSyncMode : "auto",
    useProxy: typeof raw.useProxy === "boolean" ? raw.useProxy : undefined,
    proxyMode: isValidProxyMode(raw.proxyMode) ? raw.proxyMode : undefined,
    proxyCountry: raw.proxyCountry?.trim().toUpperCase() || undefined,
    proxyProtocol: isValidProtocol(raw.proxyProtocol) ? raw.proxyProtocol : undefined,
    preferredProxy: raw.preferredProxy && raw.preferredProxy.ip && raw.preferredProxy.port ? raw.preferredProxy : undefined,
  };
}

function isValidUaProfile(v: string | undefined): v is StalkerUaProfile {
  return v === "mag" || v === "mag-modern" || v === "tivimate" || v === "chrome-stb";
}

function isValidChannelSyncMode(v: string | undefined): v is ChannelSyncMode {
  return v === "auto" || v === "all" || v === "ordered";
}

function isValidProxyMode(v: string | undefined): v is ProxyMode {
  return v === "direct_first" || v === "proxy_first" || v === "proxy_only" || v === "direct_only";
}

export async function loadAllPortals(env: AppEnv): Promise<Array<{ portal: PortalConfig; source: SafePortalSummary["source"] }>> {
  const entries: Array<{ portal: PortalConfig; source: SafePortalSummary["source"] }> = [];
  const seenIds = new Set<string>();

  const pushUnique = (portal: PortalConfig | null, source: SafePortalSummary["source"]) => {
    if (!portal || seenIds.has(portal.id)) return;
    seenIds.add(portal.id);
    entries.push({ portal, source });
  };

  // 1. Default portal from secrets/vars
  if (env.STALKER_HOST && env.STALKER_MAC) {
    const def = normalizePortalEntry(
      {
        id: "default",
        name: env.DEFAULT_PORTAL_NAME || "Default Portal",
        host: env.STALKER_HOST,
        mac: env.STALKER_MAC,
        serial: env.STALKER_SERIAL,
        deviceId: env.STALKER_DEVICE_ID,
        deviceId2: env.STALKER_DEVICE_ID_2,
        stbType: env.STALKER_STB_TYPE,
        apiSignature: env.STALKER_API_SIGNATURE,
      },
      env,
      "default"
    );
    pushUnique(def, "default");
  }

  // 2. Multi-portal JSON secret/var
  if (env.PORTALS_JSON) {
    try {
      const parsed = JSON.parse(env.PORTALS_JSON);
      if (Array.isArray(parsed)) {
        parsed.forEach((item, i) => {
          if (item && typeof item === "object") {
            pushUnique(normalizePortalEntry(item, env, `portal-${i + 1}`), "env");
          }
        });
      }
    } catch {
      // Malformed PORTALS_JSON is ignored safely.
    }
  }

  // 3. KV-managed dynamic portals
  const kvPortals = await cacheGetJson<PortalConfig[]>(env, KV_PORTALS_KEY);
  if (Array.isArray(kvPortals)) {
    kvPortals.forEach((item, i) => {
      if (item && typeof item === "object") {
        pushUnique(normalizePortalEntry(item, env, `kv-${i + 1}`), "kv");
      }
    });
  }

  // 4. Overlay pinned working proxies saved by the proxy scanner (used as fallback in direct_first mode, or primary when proxy is enabled)
  const pinnedMap = await listPinnedProxies(env);
  for (const entry of entries) {
    const pinned = pinnedMap[entry.portal.id];
    if (pinned && pinned.ip && pinned.port) {
      entry.portal.preferredProxy = pinned;
    }
  }

  return entries;
}

export async function saveKvPortal(env: AppEnv, raw: Partial<PortalConfig>): Promise<PortalConfig> {
  const portal = normalizePortalEntry(raw, env, raw.id || `portal-${Date.now()}`);
  if (!portal) {
    throw new Error("Both host and mac are required to save a portal.");
  }
  const existing = (await cacheGetJson<PortalConfig[]>(env, KV_PORTALS_KEY)) ?? [];
  const filtered = existing.filter((p) => p.id !== portal.id);
  filtered.push(portal);
  // Store for 1 year (KV max practical persistence via high TTL or no expiration; we put 365 days)
  await cachePutJson(env, KV_PORTALS_KEY, filtered, 365 * 24 * 60 * 60);
  return portal;
}

export async function patchKvPortal(
  env: AppEnv,
  id: string,
  patch: Partial<PortalConfig>
): Promise<PortalConfig | null> {
  const existing = (await cacheGetJson<PortalConfig[]>(env, KV_PORTALS_KEY)) ?? [];
  const idx = existing.findIndex((p) => p.id === id);
  if (idx === -1) return null;
  const merged = normalizePortalEntry({ ...existing[idx], ...patch, id: existing[idx].id }, env, existing[idx].id);
  if (!merged) return null;
  existing[idx] = merged;
  await cachePutJson(env, KV_PORTALS_KEY, existing, 365 * 24 * 60 * 60);
  return merged;
}

export async function deleteKvPortal(env: AppEnv, id: string): Promise<boolean> {
  const existing = (await cacheGetJson<PortalConfig[]>(env, KV_PORTALS_KEY)) ?? [];
  const next = existing.filter((p) => p.id !== id);
  if (next.length === existing.length) return false;
  await cachePutJson(env, KV_PORTALS_KEY, next, 365 * 24 * 60 * 60);
  return true;
}

export function toSafePortalSummary(
  portal: PortalConfig,
  source: SafePortalSummary["source"]
): SafePortalSummary {
  const pp = portal.preferredProxy;
  return {
    id: portal.id,
    name: portal.name,
    host: portal.host,
    protocol: portal.protocol,
    macMasked: maskMac(portal.mac),
    stbType: portal.stbType,
    apiPath: portal.apiPath,
    uaProfile: portal.uaProfile,
    linkType: portal.linkType,
    timezone: portal.timezone,
    autoDeviceIds: portal.autoDeviceIds,
    usePost: portal.usePost,
    skipSecondHandshake: portal.skipSecondHandshake,
    channelSyncMode: portal.channelSyncMode,
    proxyMode: portal.proxyMode,
    proxyCountry: portal.proxyCountry,
    proxyProtocol: portal.proxyProtocol,
    source,
    useProxy: portal.useProxy,
    preferredProxy: pp ? `${pp.protocol}://${pp.ip}:${pp.port} (${pp.country})` : null,
  };
}

export async function resolvePortalConfig(
  env: AppEnv,
  url: URL
): Promise<{ portal: PortalConfig | null; queryCreds: Record<string, string>; source: SafePortalSummary["source"] | null }> {
  const allowQuery = parseBool(env.ALLOW_QUERY_CREDENTIALS, true);
  const queryCreds: Record<string, string> = {};

  // Check explicit query credentials first (if enabled)
  const qHost = url.searchParams.get("host")?.trim();
  const qMac = url.searchParams.get("mac")?.trim();
  if (allowQuery && qHost && qMac) {
    const qSerial = url.searchParams.get("serial")?.trim() || "";
    const qDev1 = url.searchParams.get("device_id")?.trim() || "";
    const qDev2 = url.searchParams.get("device_id_2")?.trim() || "";
    const qStb = url.searchParams.get("stb_type")?.trim() || env.STALKER_STB_TYPE || "MAG250";
    const qProto = url.searchParams.get("protocol")?.trim().toLowerCase();
    const qSig = url.searchParams.get("api_signature")?.trim() || env.STALKER_API_SIGNATURE || "263";
    const qUa = url.searchParams.get("ua")?.trim() || defaultUserAgent(env);

    const portal = normalizePortalEntry(
      {
        id: "query",
        name: qHost,
        host: qHost,
        mac: qMac,
        serial: qSerial,
        deviceId: qDev1,
        deviceId2: qDev2,
        stbType: qStb,
        apiSignature: qSig,
        protocol: qProto === "https" || qProto === "http" ? qProto : undefined,
        userAgent: qUa,
      },
      env,
      "query"
    );

    if (portal) {
      queryCreds.host = qHost;
      queryCreds.mac = qMac;
      if (qSerial) queryCreds.serial = qSerial;
      if (qDev1) queryCreds.device_id = qDev1;
      if (qDev2) queryCreds.device_id_2 = qDev2;
      if (url.searchParams.get("stb_type")) queryCreds.stb_type = qStb;
      if (url.searchParams.get("protocol")) queryCreds.protocol = portal.protocol;
      return { portal, queryCreds, source: "query" };
    }
  }

  // Otherwise resolve named portal or default
  const all = await loadAllPortals(env);
  if (all.length === 0) {
    return { portal: null, queryCreds, source: null };
  }

  const requestedId = url.searchParams.get("portal")?.trim().toLowerCase();
  if (requestedId) {
    const match = all.find((item) => item.portal.id === requestedId);
    if (match) {
      return { portal: match.portal, queryCreds, source: match.source };
    }
    return { portal: null, queryCreds, source: null };
  }

  return { portal: all[0].portal, queryCreds, source: all[0].source };
}

export async function getPortalCacheKey(portal: PortalConfig): Promise<string> {
  const fingerprint = `${portal.protocol}://${portal.host}|${portal.mac}|${portal.serial}|${portal.deviceId}`;
  return (await sha256Hex(fingerprint)).slice(0, 16);
}

export function parseCustomProxyUrl(raw: string | undefined): ProxyNode | null {
  if (!raw || !raw.trim()) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  const proto = parsed.protocol.replace(":", "").toLowerCase();
  if (!isValidProtocol(proto)) return null;
  const port = parsed.port
    ? Number.parseInt(parsed.port, 10)
    : proto === "https"
      ? 443
      : proto === "socks5" || proto === "socks4"
        ? 1080
        : 8080;
  if (!parsed.hostname || !Number.isInteger(port) || port <= 0 || port > 65535) return null;

  return {
    id: `custom:${parsed.hostname}:${port}`,
    ip: parsed.hostname,
    port,
    protocol: proto,
    protocols: [proto],
    country: "CUSTOM",
    city: "",
    anonymityLevel: "private",
    latency: 0,
    responseTime: 0,
    speed: 0,
    upTime: 100,
    lastChecked: Math.floor(Date.now() / 1000),
    username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
    password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
  };
}

export function resolveProxyOptions(
  env: AppEnv,
  url: URL,
  portal?: PortalConfig | null
): ProxyFetchOptions {
  const qProxy = url.searchParams.get("proxy")?.trim().toLowerCase() ?? null;
  const strictParam = parseBool(url.searchParams.get("strict_proxy"), false);
  const customProxy = parseCustomProxyUrl(env.CUSTOM_PROXY_URL);
  const rawPreferred = portal?.preferredProxy ?? null;
  const preferredProxy =
    rawPreferred && ((rawPreferred.country || "").toUpperCase() === "IN" || (rawPreferred.country || "").toUpperCase() === "CUSTOM")
      ? rawPreferred
      : null;
  const envEnabled = parseBool(env.PROXY_ENABLED, false);

  let mode: ProxyMode = "direct_first";
  let enabled = false;
  let strictPinned = strictParam;

  if (qProxy === "only" || qProxy === "strict" || strictParam) {
    mode = "proxy_only";
    enabled = true;
    strictPinned = Boolean(preferredProxy || customProxy);
  } else if (qProxy !== null) {
    if (parseBool(qProxy, false)) {
      mode = preferredProxy || customProxy ? "proxy_only" : "proxy_first";
      enabled = true;
    } else {
      mode = "direct_only";
      enabled = false;
    }
  } else if (portal?.proxyMode === "proxy_only") {
    mode = "proxy_only";
    enabled = true;
    strictPinned = Boolean(preferredProxy || customProxy);
  } else if (portal?.proxyMode) {
    mode = portal.proxyMode;
    enabled = portal.proxyMode === "proxy_first" || Boolean(customProxy || preferredProxy);
  } else if (portal?.useProxy === false) {
    mode = "direct_only";
    enabled = false;
  } else if (portal?.useProxy === true || envEnabled) {
    mode = preferredProxy || customProxy ? "proxy_only" : "proxy_first";
    enabled = true;
    strictPinned = Boolean(preferredProxy || customProxy);
  } else {
    // Default: fast direct connection first, automatic fallback to customProxy / pinned IN proxy / IN pool
    mode = "direct_first";
    enabled = Boolean(customProxy || preferredProxy);
  }

  if (mode === "proxy_only" && (preferredProxy || customProxy)) {
    strictPinned = true;
  }

  const qProto = url.searchParams.get("proxy_protocol")?.trim().toLowerCase();
  const envProto = (env.PROXY_PROTOCOL || "http").trim().toLowerCase();
  const protocol: ProxyProtocol = isValidProtocol(qProto)
    ? qProto
    : portal?.proxyProtocol ?? (isValidProtocol(envProto) ? envProto : "http");

  // Always enforce Indian (IN) proxies only
  const country = "IN";

  const qSource = (url.searchParams.get("source") || url.searchParams.get("proxy_source") || env.PROXY_SOURCE || "all")
    .trim()
    .toLowerCase();
  const source: "all" | "geonode" | "proxifly" =
    qSource === "geonode" || qSource === "proxifly" ? qSource : "all";

  const extraUrls = (env.PROXY_EXTRA_URLS || "https://raw.githubusercontent.com/proxifly/free-proxy-list/refs/heads/main/proxies/countries/IN/data.txt")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.startsWith("http://") || s.startsWith("https://"));

  return {
    enabled,
    mode,
    source,
    apiUrl: env.PROXY_API_URL || "https://proxylist.geonode.com/api/proxy-list",
    extraUrls,
    protocol,
    country,
    minUptime: parseIntEnv(env.PROXY_MIN_UPTIME, 70, 0),
    maxAttempts: Math.min(8, parseIntEnv(env.PROXY_MAX_ATTEMPTS, 3, 1)),
    timeoutMs: parseIntEnv(env.PROXY_TIMEOUT_MS, 7000, 1500),
    cacheTtl: parseIntEnv(env.PROXY_CACHE_TTL, 300, 60),
    fallbackDirect: mode === "proxy_only" ? false : parseBool(env.PROXY_FALLBACK_DIRECT, true),
    strictPinned,
    preferredProxy,
    customProxy,
  };
}

export function extractApiKey(request: Request, url: URL): string {
  const headerKey = request.headers.get("X-API-Key");
  if (headerKey) return headerKey.trim();
  const auth = request.headers.get("Authorization");
  if (auth && auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  return (url.searchParams.get("key") || url.searchParams.get("apikey") || "").trim();
}

export async function verifyApiKey(request: Request, url: URL, env: AppEnv): Promise<boolean> {
  const expected = env.API_KEY?.trim();
  if (!expected) return true; // Auth disabled when API_KEY secret is unset
  const provided = extractApiKey(request, url);
  if (!provided) return false;
  return timingSafeEqualStrings(provided, expected);
}

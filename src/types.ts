export type StalkerUaProfile = "mag" | "mag-modern" | "tivimate" | "chrome-stb";
export type ChannelSyncMode = "auto" | "all" | "ordered";

export interface PortalConfig {
  id: string;
  name: string;
  host: string;
  protocol: "http" | "https";
  mac: string;
  serial: string;
  deviceId: string;
  deviceId2: string;
  signature?: string;
  stbType: string;
  apiSignature: string;
  userAgent: string;
  /** Optional custom Stalker API endpoint path (e.g. /portal.php or /stalker_portal/server/load.php) */
  apiPath?: string;
  /** UA preset inspired by NexusSTB */
  uaProfile?: StalkerUaProfile;
  linkType?: "WiFi" | "Ethernet";
  timezone?: string;
  /** Auto-compute SN/deviceId/deviceId2/signature from MAC when blank */
  autoDeviceIds?: boolean;
  /** Send Stalker API queries as POST form-urlencoded to bypass GET WAF rules */
  usePost?: boolean;
  /** Skip 2nd handshake call to preserve strict single-token portals */
  skipSecondHandshake?: boolean;
  /** Channel fetch strategy: auto (try get_all_channels then get_ordered_list), all, or ordered */
  channelSyncMode?: ChannelSyncMode;
  hwVersion?: string;
  hwVersion2?: string;
  /** Optional portal-specific proxy override */
  useProxy?: boolean;
  proxyMode?: ProxyMode;
  proxyCountry?: string;
  proxyProtocol?: ProxyProtocol;
  /** Pinned working proxy discovered by proxy scanner */
  preferredProxy?: ProxyNode;
}

export interface SafePortalSummary {
  id: string;
  name: string;
  host: string;
  protocol: "http" | "https";
  macMasked: string;
  stbType: string;
  apiPath?: string;
  uaProfile?: StalkerUaProfile;
  linkType?: "WiFi" | "Ethernet";
  timezone?: string;
  autoDeviceIds?: boolean;
  usePost?: boolean;
  skipSecondHandshake?: boolean;
  channelSyncMode?: ChannelSyncMode;
  proxyMode?: ProxyMode;
  proxyCountry?: string;
  proxyProtocol?: ProxyProtocol;
  source: "default" | "env" | "kv" | "query";
  useProxy?: boolean;
  preferredProxy?: string | null;
}

export interface StalkerProfile {
  ip?: string;
  created?: string;
  login?: string;
  name?: string;
  phone?: string;
  status?: number | string;
  storages?: Record<string, { max_online?: number | string; [key: string]: unknown }>;
  [key: string]: unknown;
}

export interface StalkerAccountInfo {
  end_date?: string;
  tariff_plan?: string;
  mac?: string;
  fname?: string;
  phone?: string;
  [key: string]: unknown;
}

export interface StalkerSession {
  token: string;
  profile: StalkerProfile;
  accountInfo: StalkerAccountInfo;
  obtainedAt: number;
  cached: boolean;
  usedProxy?: string | null;
}

export interface Genre {
  id: string;
  title: string;
  alias?: string;
  censored?: number;
}

export interface Channel {
  id: string;
  name: string;
  cmd: string;
  streamId: string;
  tvgId: string;
  genreId: string;
  groupTitle: string;
  logo: string;
  number?: string;
  hd?: boolean;
  archive?: boolean;
  archiveDuration?: number;
}

export interface VodCategory {
  id: string;
  title: string;
  alias?: string;
  censored?: number;
}

export interface VodItem {
  id: string;
  name: string;
  cmd: string;
  categoryId: string;
  groupTitle: string;
  logo: string;
  year?: string;
  rating?: string;
  duration?: string;
  description?: string;
  genres?: string;
  director?: string;
  actors?: string;
  hd?: boolean;
  isSeries?: boolean;
}

export interface SeriesEpisode {
  id: string;
  seriesNumber: number;
  seasonNumber: number;
  name: string;
  cmd: string;
  categoryId: string;
  groupTitle: string;
  logo: string;
}

export interface EpgProgram {
  id?: string;
  ch_id?: string;
  name?: string;
  descr?: string;
  time?: string;
  time_to?: string;
  start_timestamp?: number;
  stop_timestamp?: number;
  duration?: number;
  mark_archive?: number | string;
  real_id?: string | number;
}

export type ProxyProtocol = "http" | "https" | "socks5" | "socks4";

export interface ProxyNode {
  id: string;
  ip: string;
  port: number;
  protocol: ProxyProtocol;
  protocols: ProxyProtocol[];
  country: string;
  city: string;
  anonymityLevel: string;
  latency: number;
  responseTime: number;
  speed: number;
  upTime: number;
  lastChecked: number;
  isp?: string;
  org?: string;
  username?: string;
  password?: string;
  source?: string;
}

export type ProxyMode = "direct_first" | "proxy_first" | "proxy_only" | "direct_only";
export type ProxySource = "all" | "geonode" | "proxifly";

export interface ProxyFetchOptions {
  enabled: boolean;
  mode?: ProxyMode;
  source?: ProxySource;
  apiUrl: string;
  extraUrls?: string[];
  protocol: ProxyProtocol;
  country: string;
  minUptime: number;
  maxAttempts: number;
  timeoutMs: number;
  cacheTtl: number;
  fallbackDirect: boolean;
  strictPinned?: boolean;
  preferredProxy?: ProxyNode | null;
  customProxy?: ProxyNode | null;
}

export interface ProxyFetchResult {
  response: Response;
  usedProxy: string | null;
  finalUrl?: string;
  attempts: Array<{ target: string; ok: boolean; status?: number; error?: string; durationMs: number }>;
}

export interface SavedHit {
  id: string;
  mode: "portal" | "connectivity";
  portalId: string;
  portalName: string;
  portalHost: string;
  portalProtocol?: "http" | "https";
  macMasked?: string;
  targetUrl?: string;
  proxy: ProxyNode;
  status: number;
  durationMs: number;
  tokenReceived?: boolean;
  serverIp?: string;
  expires?: string;
  tariff?: string;
  maxOnline?: string | number;
  sample?: string;
  verifiedAt: number;
}

export interface ProxyScanResultItem {
  proxy: ProxyNode;
  hit: boolean;
  status?: number;
  durationMs: number;
  error?: string;
  saved?: boolean;
  tokenReceived?: boolean;
  serverIp?: string;
  expires?: string;
  tariff?: string;
  maxOnline?: string | number;
  sample?: string;
}

export interface PlaylistOptions {
  type: "live" | "vod" | "series" | "all";
  group?: string;
  excludeGroup?: string;
  search?: string;
  regex?: string;
  sort?: "default" | "name_asc" | "name_desc" | "group" | "number";
  limit?: number;
  hdOnly?: boolean;
  includeInfo?: boolean;
  userAgent?: string;
  streamMode: "redirect" | "proxy";
  useProxy?: boolean;
  proxyCountry?: string;
  portalId?: string;
  apiKey?: string;
  /** Query-string credentials forwarded onto generated stream URLs if query auth was used */
  queryCreds?: Record<string, string>;
}

export interface AppSecrets {
  API_KEY?: string;
  STALKER_HOST?: string;
  STALKER_MAC?: string;
  STALKER_SERIAL?: string;
  STALKER_DEVICE_ID?: string;
  STALKER_DEVICE_ID_2?: string;
  PORTALS_JSON?: string;
  CUSTOM_PROXY_URL?: string;
}

export type AppEnv = {
  [K in keyof Env]: Env[K] extends string ? string : Env[K];
} & AppSecrets;

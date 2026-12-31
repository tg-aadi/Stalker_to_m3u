import { connect } from "cloudflare:sockets";
import { cacheGetJson, cachePutJson } from "./cache";
import type { RequestLogger } from "./logger";
import type {
  AppEnv,
  ProxyFetchOptions,
  ProxyFetchResult,
  ProxyNode,
  ProxyProtocol,
} from "./types";

interface GeonodeRawProxy {
  _id?: string;
  ip?: string;
  port?: string | number;
  protocols?: string[];
  country?: string;
  city?: string;
  anonymityLevel?: string;
  latency?: number;
  responseTime?: number;
  speed?: number;
  upTime?: number;
  lastChecked?: number;
  isp?: string;
  org?: string;
}

interface GeonodeResponse {
  data?: GeonodeRawProxy[];
  total?: number;
}

const VALID_PROTOCOLS = new Set<ProxyProtocol>(["http", "https", "socks5", "socks4"]);

/**
 * Normalizes raw entries from https://proxylist.geonode.com/api/proxy-list into typed ProxyNodes.
 */
export function normalizeGeonodeProxies(
  rawList: GeonodeRawProxy[],
  preferredProtocol?: ProxyProtocol,
  minUptime = 0
): ProxyNode[] {
  const nodes: ProxyNode[] = [];
  for (const item of rawList) {
    if (!item.ip || !item.port) continue;
    const port = typeof item.port === "number" ? item.port : Number.parseInt(item.port, 10);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) continue;

    const protocols = (item.protocols ?? [])
      .map((p) => p.toLowerCase() as ProxyProtocol)
      .filter((p) => VALID_PROTOCOLS.has(p));

    if (protocols.length === 0) continue;
    if (preferredProtocol && !protocols.includes(preferredProtocol)) continue;

    const upTime = typeof item.upTime === "number" ? item.upTime : 0;
    if (upTime < minUptime) continue;

    const protocol: ProxyProtocol =
      preferredProtocol && protocols.includes(preferredProtocol)
        ? preferredProtocol
        : protocols.includes("http")
          ? "http"
          : protocols.includes("socks5")
            ? "socks5"
            : protocols[0];

    nodes.push({
      id: item._id || `${item.ip}:${port}`,
      ip: item.ip.trim(),
      port,
      protocol,
      protocols,
      country: (item.country || "??").toUpperCase(),
      city: item.city || "",
      anonymityLevel: item.anonymityLevel || "unknown",
      latency: typeof item.latency === "number" ? Math.round(item.latency) : 0,
      responseTime: typeof item.responseTime === "number" ? Math.round(item.responseTime) : 0,
      speed: typeof item.speed === "number" ? Math.round(item.speed) : 0,
      upTime: Math.round(upTime * 10) / 10,
      lastChecked: typeof item.lastChecked === "number" ? item.lastChecked : 0,
      isp: item.isp,
      org: item.org,
    });
  }

  // Sort by highest uptime, then lowest latency/responseTime
  nodes.sort((a, b) => {
    if (Math.abs(b.upTime - a.upTime) > 5) return b.upTime - a.upTime;
    const latA = a.responseTime || a.latency || 99999;
    const latB = b.responseTime || b.latency || 99999;
    return latA - latB;
  });

  return nodes;
}

/**
 * Parses plain-text proxy lists (such as Proxifly data.txt) containing lines like:
 *   socks5://103.176.187.228:9090
 *   http://1.2.3.4:8080
 *   1.2.3.4:3128
 */
export function parseTextProxyList(
  text: string,
  opts: {
    sourceUrl?: string;
    sourceLabel?: string;
    preferredProtocol?: ProxyProtocol | "";
    countryFilter?: string;
    defaultCountry?: string;
    defaultProtocol?: ProxyProtocol;
  } = {}
): ProxyNode[] {
  const detectedCountryMatch = (opts.sourceUrl || "").match(/\/countries\/([A-Z]{2})\//i);
  const defaultCountry = (opts.defaultCountry || detectedCountryMatch?.[1] || "??").toUpperCase();
  const sourceLabel = opts.sourceLabel || "proxifly";
  const wantProto = opts.preferredProtocol ? opts.preferredProtocol.toLowerCase() : "";
  const wantCountry = (opts.countryFilter || "").toUpperCase();

  if (wantCountry && defaultCountry !== "??" && defaultCountry !== wantCountry) {
    return [];
  }

  const seen = new Set<string>();
  const nodes: ProxyNode[] = [];
  const lines = text.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    let protocol: ProxyProtocol = opts.defaultProtocol || "http";
    let hostPort = line;
    const schemeMatch = line.match(/^(http|https|socks5|socks4):\/\/(.+)$/i);
    if (schemeMatch) {
      protocol = schemeMatch[1].toLowerCase() as ProxyProtocol;
      hostPort = schemeMatch[2].trim();
    }

    // Strip any trailing path/auth noise
    hostPort = hostPort.split("/")[0].trim();
    const colon = hostPort.lastIndexOf(":");
    if (colon <= 0) continue;
    const ip = hostPort.slice(0, colon).trim();
    const port = Number.parseInt(hostPort.slice(colon + 1).trim(), 10);
    if (!ip || !Number.isInteger(port) || port <= 0 || port > 65535) continue;

    if (wantProto && protocol !== wantProto) continue;
    const key = `${protocol}://${ip}:${port}`;
    if (seen.has(key)) continue;
    seen.add(key);

    nodes.push({
      id: `${sourceLabel}:${key}`,
      ip,
      port,
      protocol,
      protocols: [protocol],
      country: defaultCountry,
      city: "",
      anonymityLevel: "unknown",
      latency: 0,
      responseTime: 0,
      speed: 0,
      upTime: 80,
      lastChecked: Math.floor(Date.now() / 1000),
      source: sourceLabel,
    });
  }

  return nodes;
}

export function buildGeonodeUrl(options: Pick<ProxyFetchOptions, "apiUrl" | "protocol" | "country">, limit = 50): string {
  const url = new URL(options.apiUrl || "https://proxylist.geonode.com/api/proxy-list");
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("page", "1");
  url.searchParams.set("sort_by", "latency");
  url.searchParams.set("sort_type", "asc");
  if (options.protocol) {
    url.searchParams.set("protocols", options.protocol);
  }
  // Enforce India-only proxies
  const country = (options.country || "IN").toUpperCase();
  url.searchParams.set("country", country === "IN" ? "IN" : "IN");
  return url.toString();
}

export const DEFAULT_PROXIFLY_IN_URL =
  "https://raw.githubusercontent.com/proxifly/free-proxy-list/refs/heads/main/proxies/countries/IN/data.txt";

export async function getProxyPool(
  env: AppEnv,
  ctx: ExecutionContext | null,
  options: Pick<ProxyFetchOptions, "apiUrl" | "extraUrls" | "source" | "protocol" | "country" | "minUptime" | "cacheTtl">,
  forceRefresh = false,
  logger?: RequestLogger
): Promise<{ proxies: ProxyNode[]; cached: boolean; sourceUrl: string; sources: string[] }> {
  const sourceMode = options.source || "all";
  // Enforce Indian proxies ONLY across all sources
  const enforcedCountry = "IN";
  const geonodeUrl = buildGeonodeUrl({ ...options, country: enforcedCountry }, 40);
  const extraUrls = (options.extraUrls && options.extraUrls.length > 0)
    ? options.extraUrls
    : [DEFAULT_PROXIFLY_IN_URL];

  const activeSources: string[] = [];
  if (sourceMode === "all" || sourceMode === "geonode") activeSources.push(geonodeUrl);
  if (sourceMode === "all" || sourceMode === "proxifly") activeSources.push(...extraUrls);

  const primarySourceUrl = activeSources[0] || geonodeUrl;
  const cacheKey = `proxies:v4:${sourceMode}:${options.protocol || "any"}:${enforcedCountry}:${options.minUptime}`;

  if (!forceRefresh) {
    const cached = await cacheGetJson<ProxyNode[]>(env, cacheKey);
    if (cached && cached.length > 0) {
      const usableIn = cached.filter((n) => isUsablePoolProxy(n));
      if (usableIn.length > 0) {
        return { proxies: usableIn, cached: true, sourceUrl: primarySourceUrl, sources: activeSources };
      }
    }
  }

  const fetchedLists: ProxyNode[][] = [];

  if (sourceMode === "all" || sourceMode === "geonode") {
    try {
      logger?.info("fetching_geonode_proxies", { sourceUrl: geonodeUrl });
      const resp = await fetch(geonodeUrl, {
        headers: {
          Accept: "application/json",
          "User-Agent": "Stalker-to-M3U-Worker/2.0",
        },
        signal: AbortSignal.timeout(8000),
      });
      if (resp.ok) {
        const data = (await resp.json()) as GeonodeResponse;
        let nodes = normalizeGeonodeProxies(data.data ?? [], options.protocol, options.minUptime)
          .filter((n) => isUsablePoolProxy(n));
        if (nodes.length === 0 && options.minUptime > 0) {
          nodes = normalizeGeonodeProxies(data.data ?? [], options.protocol, 0)
            .filter((n) => isUsablePoolProxy(n));
        }
        nodes.forEach((n) => { n.source = "geonode"; });
        fetchedLists.push(nodes);
      }
    } catch (err) {
      logger?.warn("geonode_fetch_failed", { error: err instanceof Error ? err.message : String(err) });
    }
  }

  if (sourceMode === "all" || sourceMode === "proxifly") {
    for (const textUrl of extraUrls) {
      try {
        logger?.info("fetching_text_proxy_list", { sourceUrl: textUrl });
        const resp = await fetch(textUrl, {
          headers: {
            Accept: "text/plain",
            "User-Agent": "Stalker-to-M3U-Worker/2.0",
          },
          signal: AbortSignal.timeout(8000),
        });
        if (resp.ok) {
          const text = await resp.text();
          const nodes = parseTextProxyList(text, {
            sourceUrl: textUrl,
            sourceLabel: "proxifly",
            preferredProtocol: options.protocol,
            countryFilter: enforcedCountry,
          }).filter((n) => isUsablePoolProxy(n));
          fetchedLists.push(nodes);
        }
      } catch (err) {
        logger?.warn("text_proxy_list_fetch_failed", {
          sourceUrl: textUrl,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  // Merge and deduplicate across sources while interleaving so both Geonode IN & Proxifly IN are sampled
  const seen = new Set<string>();
  const proxies: ProxyNode[] = [];
  const maxLen = fetchedLists.reduce((m, list) => Math.max(m, list.length), 0);
  for (let i = 0; i < maxLen; i++) {
    for (const list of fetchedLists) {
      const node = list[i];
      if (!node || !isUsablePoolProxy(node)) continue;
      const key = `${node.protocol}://${node.ip}:${node.port}`;
      if (seen.has(key)) continue;
      seen.add(key);
      proxies.push(node);
    }
  }

  if (proxies.length > 0) {
    const write = cachePutJson(env, cacheKey, proxies, Math.max(60, options.cacheTtl));
    if (ctx) {
      ctx.waitUntil(write);
    } else {
      await write;
    }
  }

  return { proxies, cached: false, sourceUrl: primarySourceUrl, sources: activeSources };
}

/**
 * Excludes non-Indian entries and port-80 web servers (which Cloudflare Workers TCP sockets
 * frequently block or receive fake 404/403 responses from).
 */
export function isUsablePoolProxy(node: Pick<ProxyNode, "country" | "port">): boolean {
  return (node.country || "").toUpperCase() === "IN" && node.port !== 80;
}

/**
 * Decodes an HTTP/1.1 Transfer-Encoding: chunked body stream into raw bytes.
 */
export function createChunkedDecoderStream(): TransformStream<Uint8Array, Uint8Array> {
  let buffer = new Uint8Array(0);
  let state: "size" | "data" | "crlf" | "done" = "size";
  let remaining = 0;

  const append = (chunk: Uint8Array) => {
    const merged = new Uint8Array(buffer.length + chunk.length);
    merged.set(buffer, 0);
    merged.set(chunk, buffer.length);
    buffer = merged;
  };

  const indexOfCrlf = (arr: Uint8Array): number => {
    for (let i = 0; i < arr.length - 1; i++) {
      if (arr[i] === 13 && arr[i + 1] === 10) return i;
    }
    return -1;
  };

  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (state === "done") return;
      append(chunk);

      while (true) {
        if (state === "size") {
          const idx = indexOfCrlf(buffer);
          if (idx === -1) return;
          const line = new TextDecoder().decode(buffer.subarray(0, idx));
          buffer = buffer.subarray(idx + 2);
          const hex = line.split(";")[0].trim();
          const size = Number.parseInt(hex, 16);
          if (!Number.isFinite(size) || size < 0) {
            controller.error(new Error(`Invalid chunk size: ${line}`));
            return;
          }
          if (size === 0) {
            state = "done";
            controller.terminate();
            return;
          }
          remaining = size;
          state = "data";
        }

        if (state === "data") {
          if (buffer.length === 0) return;
          const take = Math.min(remaining, buffer.length);
          controller.enqueue(buffer.subarray(0, take));
          buffer = buffer.subarray(take);
          remaining -= take;
          if (remaining === 0) {
            state = "crlf";
          } else {
            return;
          }
        }

        if (state === "crlf") {
          if (buffer.length < 2) return;
          buffer = buffer.subarray(2);
          state = "size";
        }
      }
    },
    flush(controller) {
      if (state !== "done") {
        controller.error(new Error("Truncated chunked HTTP response from proxy"));
      }
    },
  });
}

/**
 * Parses raw HTTP/1.1 response status line and headers.
 */
export function parseHttpResponseHead(headText: string): {
  status: number;
  statusText: string;
  headers: Headers;
} {
  const lines = headText.split("\r\n");
  const statusLine = lines.shift() || "";
  const match = statusLine.match(/^HTTP\/\d\.\d\s+(\d{3})(?:\s+(.*))?$/i);
  if (!match) {
    throw new Error(`Malformed HTTP response status line: ${statusLine.slice(0, 80)}`);
  }
  const status = Number.parseInt(match[1], 10);
  const statusText = (match[2] || "").trim();
  const headers = new Headers();
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    const val = line.slice(colon + 1).trim();
    headers.append(key, val);
  }
  return { status, statusText, headers };
}

function findHeaderEnd(bytes: Uint8Array): number {
  for (let i = 0; i <= bytes.length - 4; i++) {
    if (
      bytes[i] === 13 &&
      bytes[i + 1] === 10 &&
      bytes[i + 2] === 13 &&
      bytes[i + 3] === 10
    ) {
      return i;
    }
  }
  return -1;
}

async function readUntilHeaders(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  maxHeaderBytes = 65536
): Promise<{ headText: string; remainder: Uint8Array }> {
  let buffer = new Uint8Array(0);
  while (true) {
    const { value, done } = await reader.read();
    if (value && value.length > 0) {
      const merged = new Uint8Array(buffer.length + value.length);
      merged.set(buffer, 0);
      merged.set(value, buffer.length);
      buffer = merged;
      const end = findHeaderEnd(buffer);
      if (end !== -1) {
        const headText = new TextDecoder().decode(buffer.subarray(0, end));
        const remainder = buffer.subarray(end + 4);
        return { headText, remainder };
      }
      if (buffer.length > maxHeaderBytes) {
        throw new Error("Upstream proxy HTTP header exceeded limit");
      }
    }
    if (done) {
      throw new Error("Connection closed before HTTP headers were received");
    }
  }
}

function createContentLengthStream(limit: number): TransformStream<Uint8Array, Uint8Array> {
  let read = 0;
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      const remaining = limit - read;
      if (remaining <= 0) {
        controller.terminate();
        return;
      }
      if (chunk.length >= remaining) {
        controller.enqueue(chunk.subarray(0, remaining));
        read += remaining;
        controller.terminate();
      } else {
        controller.enqueue(chunk);
        read += chunk.length;
      }
    },
    flush(controller) {
      if (read < limit) {
        controller.error(new Error(`Truncated HTTP response from proxy (${read}/${limit} bytes)`));
      }
    },
  });
}

function serializeRequestBody(body: BodyInit | null | undefined): string | undefined {
  if (typeof body === "string") return body;
  if (body instanceof URLSearchParams) return body.toString();
  return undefined;
}

function buildRawHttpRequest(
  requestTarget: string,
  method: string,
  hostHeader: string,
  headers: Headers,
  proxyAuthHeader?: string,
  bodyText?: string
): string {
  const lines: string[] = [`${method} ${requestTarget} HTTP/1.1`, `Host: ${hostHeader}`];
  const skip = new Set(["host", "connection", "proxy-connection", "proxy-authorization", "accept-encoding", "transfer-encoding"]);
  if (bodyText !== undefined) {
    skip.add("content-length");
  }
  headers.forEach((value, key) => {
    if (!skip.has(key.toLowerCase())) {
      lines.push(`${key}: ${value}`);
    }
  });
  if (proxyAuthHeader) {
    lines.push(`Proxy-Authorization: ${proxyAuthHeader}`);
  }
  if (bodyText !== undefined) {
    const byteLen = new TextEncoder().encode(bodyText).byteLength;
    lines.push(`Content-Length: ${byteLen}`);
  }
  // Request uncompressed identity bytes for reliable streaming across proxy tunnels.
  lines.push("Accept-Encoding: identity");
  lines.push("Connection: close");
  lines.push("", bodyText ?? "");
  return lines.join("\r\n");
}

function buildProxyAuthHeader(proxy: ProxyNode): string | undefined {
  if (!proxy.username) return undefined;
  const creds = `${proxy.username}:${proxy.password || ""}`;
  return `Basic ${btoa(creds)}`;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

async function performSocks5Handshake(
  socket: Socket,
  targetHost: string,
  targetPort: number,
  timeoutMs: number,
  username?: string,
  password?: string
): Promise<void> {
  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();
  try {
    const hasAuth = Boolean(username);
    // Greeting: offer no-auth (0x00) and optionally user/pass (0x02)
    await writer.write(hasAuth ? new Uint8Array([0x05, 0x02, 0x00, 0x02]) : new Uint8Array([0x05, 0x01, 0x00]));
    const greetResp = await withTimeout(reader.read(), timeoutMs, "SOCKS5 greeting");
    if (!greetResp.value || greetResp.value.length < 2 || greetResp.value[0] !== 0x05) {
      throw new Error("SOCKS5 proxy sent invalid greeting response");
    }
    const chosenMethod = greetResp.value[1];
    if (chosenMethod === 0x02) {
      if (!username) throw new Error("SOCKS5 proxy requires username/password auth");
      const u = new TextEncoder().encode(username);
      const p = new TextEncoder().encode(password || "");
      const authReq = new Uint8Array(3 + u.length + p.length);
      authReq[0] = 0x01;
      authReq[1] = u.length;
      authReq.set(u, 2);
      authReq[2 + u.length] = p.length;
      authReq.set(p, 3 + u.length);
      await writer.write(authReq);
      const authResp = await withTimeout(reader.read(), timeoutMs, "SOCKS5 auth");
      if (!authResp.value || authResp.value.length < 2 || authResp.value[1] !== 0x00) {
        throw new Error("SOCKS5 username/password authentication failed");
      }
    } else if (chosenMethod !== 0x00) {
      throw new Error(`SOCKS5 proxy rejected auth methods (method=${chosenMethod})`);
    }

    // CONNECT request using domain name (0x03)
    const hostBytes = new TextEncoder().encode(targetHost);
    const req = new Uint8Array(7 + hostBytes.length);
    req[0] = 0x05; // VER
    req[1] = 0x01; // CMD: CONNECT
    req[2] = 0x00; // RSV
    req[3] = 0x03; // ATYP: domain
    req[4] = hostBytes.length;
    req.set(hostBytes, 5);
    req[5 + hostBytes.length] = (targetPort >> 8) & 0xff;
    req[6 + hostBytes.length] = targetPort & 0xff;
    await writer.write(req);

    const connResp = await withTimeout(reader.read(), timeoutMs, "SOCKS5 connect");
    if (!connResp.value || connResp.value.length < 2 || connResp.value[0] !== 0x05 || connResp.value[1] !== 0x00) {
      const code = connResp.value?.[1] ?? -1;
      throw new Error(`SOCKS5 CONNECT failed with code ${code}`);
    }
  } finally {
    reader.releaseLock();
    writer.releaseLock();
  }
}

async function socketToHttpResponse(
  socket: Socket,
  requestText: string,
  timeoutMs: number,
  method = "GET"
): Promise<Response> {
  const writer = socket.writable.getWriter();
  await withTimeout(writer.write(new TextEncoder().encode(requestText)), timeoutMs, "Proxy write");
  writer.releaseLock();

  const reader = socket.readable.getReader();
  const { headText, remainder } = await withTimeout(readUntilHeaders(reader), timeoutMs, "Proxy read headers");
  const { status, statusText, headers } = parseHttpResponseHead(headText);

  const nullBody = method.toUpperCase() === "HEAD" || status === 204 || status === 304 || (status >= 100 && status < 200);
  if (nullBody) {
    reader.releaseLock();
    void socket.close().catch(() => {});
    return new Response(null, { status, statusText, headers });
  }

  const bodyReadTimeoutMs = Math.max(timeoutMs, 20000);
  let bodyStream: ReadableStream<Uint8Array> = new ReadableStream<Uint8Array>({
    start(controller) {
      if (remainder.length > 0) {
        controller.enqueue(remainder);
      }
    },
    async pull(controller) {
      try {
        const { value, done } = await withTimeout(reader.read(), bodyReadTimeoutMs, "Proxy read body");
        if (done) {
          controller.close();
          void socket.close().catch(() => {});
        } else if (value) {
          controller.enqueue(value);
        }
      } catch (err) {
        controller.error(err);
        void socket.close().catch(() => {});
      }
    },
    async cancel() {
      void reader.cancel().catch(() => {});
      void socket.close().catch(() => {});
    },
  });

  const transferEncoding = (headers.get("transfer-encoding") || "").toLowerCase();
  if (transferEncoding.includes("chunked")) {
    bodyStream = bodyStream.pipeThrough(createChunkedDecoderStream());
    headers.delete("transfer-encoding");
  } else {
    const contentLength = headers.get("content-length");
    if (contentLength) {
      const len = Number.parseInt(contentLength, 10);
      if (Number.isFinite(len) && len >= 0) {
        bodyStream = bodyStream.pipeThrough(createContentLengthStream(len));
      }
    }
  }

  return new Response(bodyStream, { status, statusText, headers });
}

/**
 * Fetches an HTTP(S) URL through a single Geonode HTTP/HTTPS or SOCKS5 proxy using cloudflare:sockets.
 * Note: Cloudflare Workers blocks outbound TCP to Cloudflare IP ranges and private/loopback addresses.
 */
async function performSocks4aHandshake(
  socket: Socket,
  targetHost: string,
  targetPort: number,
  timeoutMs: number
): Promise<void> {
  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();
  try {
    const hostBytes = new TextEncoder().encode(targetHost);
    // SOCKS4a CONNECT request: VER(4) CMD(1) DSTPORT(2) DSTIP(0.0.0.1) USERID(0) HOSTNAME(0)
    const req = new Uint8Array(9 + hostBytes.length + 1);
    req[0] = 0x04;
    req[1] = 0x01;
    req[2] = (targetPort >> 8) & 0xff;
    req[3] = targetPort & 0xff;
    req[4] = 0x00;
    req[5] = 0x00;
    req[6] = 0x00;
    req[7] = 0x01;
    req[8] = 0x00;
    req.set(hostBytes, 9);
    req[9 + hostBytes.length] = 0x00;

    await writer.write(req);
    const resp = await withTimeout(reader.read(), timeoutMs, "SOCKS4a connect");
    if (!resp.value || resp.value.length < 2 || resp.value[1] !== 0x5a) {
      const code = resp.value?.[1] ?? -1;
      throw new Error(`SOCKS4a CONNECT failed with code 0x${code.toString(16)}`);
    }
  } finally {
    reader.releaseLock();
    writer.releaseLock();
  }
}

async function fetchThroughProxyOnce(
  targetUrl: string,
  init: RequestInit,
  proxy: ProxyNode,
  timeoutMs: number
): Promise<Response> {
  const url = new URL(targetUrl);
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers);
  const bodyText = serializeRequestBody(init.body);
  const isHttps = url.protocol === "https:";
  const targetPort = url.port ? Number.parseInt(url.port, 10) : isHttps ? 443 : 80;
  const hostHeader = url.port ? `${url.hostname}:${url.port}` : url.hostname;
  const pathAndQuery = `${url.pathname}${url.search}`;
  const proxyAuthHeader = buildProxyAuthHeader(proxy);

  const rawSocket = connect(
    { hostname: proxy.ip, port: proxy.port },
    {
      secureTransport:
        proxy.protocol === "https"
          ? "on"
          : isHttps && proxy.protocol !== "http" && proxy.protocol !== "socks5" && proxy.protocol !== "socks4"
            ? "on"
            : "starttls",
      allowHalfOpen: true,
    }
  );

  try {
    await withTimeout(rawSocket.opened, timeoutMs, `Connect ${proxy.ip}:${proxy.port}`);

    if (proxy.protocol === "socks5") {
      await performSocks5Handshake(rawSocket, url.hostname, targetPort, timeoutMs, proxy.username, proxy.password);
      const activeSocket = isHttps ? rawSocket.startTls({ expectedServerHostname: url.hostname }) : rawSocket;
      const reqText = buildRawHttpRequest(pathAndQuery, method, hostHeader, headers, undefined, bodyText);
      return await socketToHttpResponse(activeSocket, reqText, timeoutMs, method);
    }

    if (proxy.protocol === "socks4") {
      await performSocks4aHandshake(rawSocket, url.hostname, targetPort, timeoutMs);
      const activeSocket = isHttps ? rawSocket.startTls({ expectedServerHostname: url.hostname }) : rawSocket;
      const reqText = buildRawHttpRequest(pathAndQuery, method, hostHeader, headers, undefined, bodyText);
      return await socketToHttpResponse(activeSocket, reqText, timeoutMs, method);
    }

    // HTTP forward proxy
    if (isHttps) {
      // Establish CONNECT tunnel, then upgrade to TLS
      const writer = rawSocket.writable.getWriter();
      const authLine = proxyAuthHeader ? `Proxy-Authorization: ${proxyAuthHeader}\r\n` : "";
      const connectReq = `CONNECT ${url.hostname}:${targetPort} HTTP/1.1\r\nHost: ${url.hostname}:${targetPort}\r\n${authLine}Proxy-Connection: keep-alive\r\n\r\n`;
      await withTimeout(writer.write(new TextEncoder().encode(connectReq)), timeoutMs, "HTTP CONNECT write");
      writer.releaseLock();

      const reader = rawSocket.readable.getReader();
      const { headText } = await withTimeout(readUntilHeaders(reader), timeoutMs, "HTTP CONNECT response");
      reader.releaseLock();
      const { status } = parseHttpResponseHead(headText);
      if (status < 200 || status >= 300) {
        throw new Error(`HTTP proxy CONNECT rejected with status ${status}`);
      }

      const tlsSocket = rawSocket.startTls({ expectedServerHostname: url.hostname });
      const reqText = buildRawHttpRequest(pathAndQuery, method, hostHeader, headers, undefined, bodyText);
      return await socketToHttpResponse(tlsSocket, reqText, timeoutMs, method);
    }

    // Plain HTTP absolute-URI proxy request
    const reqText = buildRawHttpRequest(targetUrl, method, hostHeader, headers, proxyAuthHeader, bodyText);
    return await socketToHttpResponse(rawSocket, reqText, timeoutMs, method);
  } catch (err) {
    // Fire-and-forget close so dead half-open sockets do not stall timeout handling
    void rawSocket.close().catch(() => {});
    throw err;
  }
}

async function fetchThroughProxyWithUrl(
  targetUrl: string,
  init: RequestInit,
  proxy: ProxyNode,
  timeoutMs: number,
  maxRedirects = 3
): Promise<{ response: Response; finalUrl: string }> {
  let currentUrl = targetUrl;
  let currentInit = init;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const resp = await fetchThroughProxyOnce(currentUrl, currentInit, proxy, timeoutMs);
    const isRedirect = resp.status === 301 || resp.status === 302 || resp.status === 303 || resp.status === 307 || resp.status === 308;
    const location = resp.headers.get("location");
    if (!isRedirect || !location || currentInit.redirect === "manual" || hop === maxRedirects) {
      return { response: resp, finalUrl: currentUrl };
    }
    try {
      const nextUrl = new URL(location, currentUrl).toString();
      try {
        await resp.body?.cancel();
      } catch {
        // Ignore cancel errors on redirect bodies
      }
      currentUrl = nextUrl;
      if (resp.status === 303 || ((resp.status === 301 || resp.status === 302) && (currentInit.method || "GET").toUpperCase() === "POST")) {
        currentInit = { ...currentInit, method: "GET", body: undefined };
      }
    } catch {
      return { response: resp, finalUrl: currentUrl };
    }
  }
  throw new Error("Exceeded maximum proxy redirects");
}

export async function fetchThroughProxy(
  targetUrl: string,
  init: RequestInit,
  proxy: ProxyNode,
  timeoutMs: number,
  maxRedirects = 3
): Promise<Response> {
  const { response } = await fetchThroughProxyWithUrl(targetUrl, init, proxy, timeoutMs, maxRedirects);
  return response;
}

function shouldFallbackFromDirect(status: number): boolean {
  return (
    status === 403 ||
    status === 502 ||
    status === 503 ||
    status === 520 ||
    status === 521 ||
    status === 522 ||
    status === 524 ||
    status === 530
  );
}

function isPublicDirectTcpHost(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "[::1]" ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return false;
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 10 || a === 127 || a === 0) return false;
    if (a === 169 && b === 254) return false;
    if (a === 192 && b === 168) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
  }
  return true;
}

async function fetchDirectTcpOnce(
  targetUrl: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const url = new URL(targetUrl);
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers);
  const bodyText = serializeRequestBody(init.body);
  const isHttps = url.protocol === "https:";
  const targetPort = url.port ? Number.parseInt(url.port, 10) : isHttps ? 443 : 80;
  const hostHeader = url.port ? `${url.hostname}:${url.port}` : url.hostname;
  const pathAndQuery = `${url.pathname}${url.search}`;

  const socket = connect(
    { hostname: url.hostname, port: targetPort },
    { secureTransport: isHttps ? "on" : "off", allowHalfOpen: true }
  );
  try {
    await withTimeout(socket.opened, timeoutMs, `Direct TCP ${url.hostname}:${targetPort}`);
    const reqText = buildRawHttpRequest(pathAndQuery, method, hostHeader, headers, undefined, bodyText);
    return await socketToHttpResponse(socket, reqText, timeoutMs, method);
  } catch (err) {
    void socket.close().catch(() => {});
    throw err;
  }
}

async function fetchDirectTcpWithUrl(
  targetUrl: string,
  init: RequestInit,
  timeoutMs: number,
  maxRedirects = 3
): Promise<{ response: Response; finalUrl: string }> {
  let currentUrl = targetUrl;
  let currentInit = init;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!isPublicDirectTcpHost(currentUrl)) {
      throw new Error(`Direct TCP blocked disallowed redirect host: ${currentUrl.slice(0, 80)}`);
    }
    const resp = await fetchDirectTcpOnce(currentUrl, currentInit, timeoutMs);
    const isRedirect = resp.status === 301 || resp.status === 302 || resp.status === 303 || resp.status === 307 || resp.status === 308;
    const location = resp.headers.get("location");
    if (!isRedirect || !location || currentInit.redirect === "manual" || hop === maxRedirects) {
      return { response: resp, finalUrl: currentUrl };
    }
    try {
      const nextUrl = new URL(location, currentUrl).toString();
      if (!isPublicDirectTcpHost(nextUrl)) {
        try { await resp.body?.cancel(); } catch {}
        throw new Error(`Direct TCP refused redirect to non-public host`);
      }
      try {
        await resp.body?.cancel();
      } catch {
        // Ignore cancel errors
      }
      currentUrl = nextUrl;
      if (resp.status === 303 || ((resp.status === 301 || resp.status === 302) && (currentInit.method || "GET").toUpperCase() === "POST")) {
        currentInit = { ...currentInit, method: "GET", body: undefined };
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes("non-public host")) throw err;
      return { response: resp, finalUrl: currentUrl };
    }
  }
  throw new Error("Exceeded maximum direct TCP redirects");
}

async function looksLikeCloudflareFetchBlock(status: number, response: Response): Promise<boolean> {
  if (status !== 403 && status !== 530) return false;
  const ct = (response.headers.get("content-type") || "").toLowerCase();
  if (!ct.includes("text/plain")) return false;
  const len = Number.parseInt(response.headers.get("content-length") || "", 10);
  if (Number.isFinite(len) && (len < 14 || len > 64)) return false;
  try {
    const snippet = (await response.clone().text()).trim();
    return /^error code:\s*(1003|1016)\b/i.test(snippet);
  } catch {
    return Number.isFinite(len) && (len === 16 || len === 17);
  }
}

/**
 * Fetches a URL supporting direct_only, direct_first, proxy_first, and proxy_only (strict IN pinned proxy) modes.
 */
export async function proxyFetch(
  env: AppEnv,
  ctx: ExecutionContext | null,
  targetUrl: string,
  init: RequestInit,
  options: ProxyFetchOptions,
  logger?: RequestLogger
): Promise<ProxyFetchResult> {
  const attempts: ProxyFetchResult["attempts"] = [];
  const effectiveMode =
    options.mode ?? (options.enabled ? "proxy_first" : "direct_only");

  const doDirect = async (label: string) => {
    const start = Date.now();
    const response = await fetch(targetUrl, {
      ...init,
      signal: init.signal ?? AbortSignal.timeout(Math.max(10000, options.timeoutMs)),
    });
    attempts.push({ target: label, ok: response.ok, status: response.status, durationMs: Date.now() - start });
    return response;
  };

  const tryDirectTcpBypass = async (prevResponse: Response): Promise<ProxyFetchResult | null> => {
    if (!isPublicDirectTcpHost(targetUrl)) return null;
    const start = Date.now();
    try {
      const tcpRes = await fetchDirectTcpWithUrl(targetUrl, init, Math.min(options.timeoutMs, 8000));
      attempts.push({ target: "direct-tcp", ok: tcpRes.response.ok, status: tcpRes.response.status, durationMs: Date.now() - start });
      logger?.info("direct_tcp_bypass_succeeded", {
        targetUrl: targetUrl.slice(0, 120),
        status: tcpRes.response.status,
      });
      try {
        await prevResponse.body?.cancel();
      } catch {
        // Ignore cancel errors
      }
      return { response: tcpRes.response, usedProxy: "DIRECT-TCP", finalUrl: tcpRes.finalUrl, attempts };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      attempts.push({ target: "direct-tcp", ok: false, error: msg, durationMs: Date.now() - start });
      logger?.warn("direct_tcp_bypass_failed", { targetUrl: targetUrl.slice(0, 120), error: msg });
      return null;
    }
  };

  if (effectiveMode === "direct_only") {
    const response = await doDirect("direct");
    if (await looksLikeCloudflareFetchBlock(response.status, response)) {
      const tcpBypass = await tryDirectTcpBypass(response);
      if (tcpBypass) return tcpBypass;
    }
    return { response, usedProxy: null, finalUrl: response.url || targetUrl, attempts };
  }

  let directFallbackResponse: Response | null = null;
  if (effectiveMode === "direct_first") {
    try {
      const response = await doDirect("direct");
      if (await looksLikeCloudflareFetchBlock(response.status, response)) {
        const tcpBypass = await tryDirectTcpBypass(response);
        if (tcpBypass && !shouldFallbackFromDirect(tcpBypass.response.status)) {
          return tcpBypass;
        }
        if (tcpBypass) {
          directFallbackResponse = tcpBypass.response;
        } else {
          directFallbackResponse = response;
        }
        logger?.warn("direct_fetch_blocked_trying_proxy", { targetUrl, status: response.status });
      } else if (!shouldFallbackFromDirect(response.status)) {
        return { response, usedProxy: null, finalUrl: response.url || targetUrl, attempts };
      } else {
        directFallbackResponse = response;
        logger?.warn("direct_fetch_blocked_trying_proxy", { targetUrl, status: response.status });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      attempts.push({ target: "direct", ok: false, error: message, durationMs: 0 });
      logger?.warn("direct_fetch_failed_trying_proxy", { targetUrl, error: message });
    }
  }

  // Build deduplicated Indian-only proxy candidate list: customProxy -> preferredProxy -> IN pool
  const candidates: ProxyNode[] = [];
  const seen = new Set<string>();
  const addCandidate = (node: ProxyNode) => {
    const c = (node.country || "").toUpperCase();
    if (c !== "IN" && c !== "CUSTOM") return;
    const key = `${node.protocol}://${node.ip}:${node.port}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(node);
  };

  if (options.customProxy) {
    addCandidate(options.customProxy);
  }
  if (options.preferredProxy) {
    addCandidate(options.preferredProxy);
  }

  // In proxy_only mode, NEVER rotate to random pool proxies if a pinned/custom proxy is configured (avoids IP-bound token mismatch)
  const skipPoolFallback = effectiveMode === "proxy_only" && candidates.length > 0;
  if (!skipPoolFallback && candidates.length < Math.max(options.maxAttempts, 2)) {
    try {
      const pool = await getProxyPool(env, ctx, { ...options, country: "IN" }, false, logger);
      const topSlice = pool.proxies.slice(0, Math.min(pool.proxies.length, 15));
      if (topSlice.length > 0) {
        const startIdx = Math.floor(Math.random() * topSlice.length);
        for (let i = 0; i < topSlice.length && candidates.length < Math.max(options.maxAttempts, 2); i++) {
          addCandidate(topSlice[(startIdx + i) % topSlice.length]);
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger?.warn("proxy_pool_load_failed", { error: message });
      attempts.push({ target: "in-proxy-pool", ok: false, error: message, durationMs: 0 });
    }
  }

  const perProxyTimeout = Math.min(options.timeoutMs, 6000);
  for (const node of candidates) {
    const label = `${node.protocol}://${node.ip}:${node.port} (${node.country})`;
    const start = Date.now();
    try {
      const { response, finalUrl } = await fetchThroughProxyWithUrl(targetUrl, init, node, perProxyTimeout);
      attempts.push({ target: label, ok: true, status: response.status, durationMs: Date.now() - start });
      logger?.info("proxy_fetch_succeeded", { proxy: label, status: response.status, durationMs: Date.now() - start });
      return { response, usedProxy: label, finalUrl, attempts };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      attempts.push({ target: label, ok: false, error: message, durationMs: Date.now() - start });
      logger?.warn("proxy_fetch_attempt_failed", { proxy: label, error: message });
    }
  }

  if (directFallbackResponse) {
    return { response: directFallbackResponse, usedProxy: null, finalUrl: directFallbackResponse.url || targetUrl, attempts };
  }

  // NEVER fall back to direct in proxy_only mode
  if (effectiveMode === "proxy_first" && options.fallbackDirect) {
    const response = await doDirect("direct-fallback");
    if (await looksLikeCloudflareFetchBlock(response.status, response)) {
      const tcpBypass = await tryDirectTcpBypass(response);
      if (tcpBypass) return tcpBypass;
    }
    return { response, usedProxy: null, finalUrl: response.url || targetUrl, attempts };
  }

  const lastError = attempts[attempts.length - 1]?.error || "No working Indian (IN) proxy available";
  throw new Error(`All IN proxy attempts failed: ${lastError}`);
}

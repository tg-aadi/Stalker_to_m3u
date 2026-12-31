import type { RequestLogger } from "./logger";
import { proxyFetch } from "./proxy";
import type { AppEnv, ProxyFetchOptions } from "./types";

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS, HEAD",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-API-Key, Range",
  "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, X-Used-Proxy, X-Cache-Status",
  "Access-Control-Max-Age": "86400",
};

export function withCors(headers?: HeadersInit): Headers {
  const out = new Headers(headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    out.set(k, v);
  }
  return out;
}

/**
 * Validates that an upstream URL is safe to proxy (HTTP/HTTPS only, non-loopback/non-private host).
 */
export function isAllowedUpstreamUrl(rawUrl: string): boolean {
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
    host === "[::1]" ||
    host === "::1" ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return false;
  }

  // Block private IPv4 ranges & link-local metadata IP (169.254.169.254)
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

/**
 * Rewrites relative and absolute URLs inside an HLS (.m3u8) manifest so segments and
 * variant playlists continue to flow through the Worker's /proxy/segment endpoint.
 */
export function rewriteHlsManifest(
  manifestText: string,
  baseUrl: string,
  proxyEndpointOrigin: string,
  passthroughParams: Record<string, string>
): string {
  const buildProxyUrl = (rawRef: string): string => {
    try {
      const resolved = new URL(rawRef, baseUrl).toString();
      const params = new URLSearchParams();
      params.set("u", resolved);
      for (const [k, v] of Object.entries(passthroughParams)) {
        if (v) params.set(k, v);
      }
      return `${proxyEndpointOrigin}/proxy/segment?${params.toString()}`;
    } catch {
      return rawRef;
    }
  };

  return manifestText
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith("#")) {
        // Rewrite URI="..." inside tags such as #EXT-X-KEY or #EXT-X-MAP
        return line.replace(/URI="([^"]+)"/gi, (_m, uri: string) => `URI="${buildProxyUrl(uri)}"`);
      }
      return buildProxyUrl(trimmed);
    })
    .join("\n");
}

function isM3u8Content(url: string, contentType: string): boolean {
  const ct = contentType.toLowerCase();
  if (ct.includes("mpegurl") || ct.includes("x-mpegurl")) return true;
  try {
    return new URL(url).pathname.toLowerCase().endsWith(".m3u8");
  } catch {
    return url.toLowerCase().includes(".m3u8");
  }
}

export async function proxyMediaStream(
  env: AppEnv,
  ctx: ExecutionContext | null,
  request: Request,
  targetUrl: string,
  options: {
    userAgent: string;
    referer?: string;
    proxyOpts: ProxyFetchOptions;
    passthroughParams: Record<string, string>;
    logger?: RequestLogger;
  }
): Promise<Response> {
  if (!isAllowedUpstreamUrl(targetUrl)) {
    return new Response(JSON.stringify({ error: "Upstream URL is disallowed" }), {
      status: 400,
      headers: withCors({ "Content-Type": "application/json" }),
    });
  }

  const doProxyAttempt = async (includeReferer: boolean) => {
    const upstreamHeaders = new Headers();
    upstreamHeaders.set("User-Agent", options.userAgent);
    if (includeReferer && options.referer) {
      upstreamHeaders.set("Referer", options.referer);
    }
    const range = request.headers.get("Range");
    if (range) {
      upstreamHeaders.set("Range", range);
    }
    const accept = request.headers.get("Accept");
    if (accept) {
      upstreamHeaders.set("Accept", accept);
    }
    return proxyFetch(
      env,
      ctx,
      targetUrl,
      {
        method: request.method === "HEAD" ? "HEAD" : "GET",
        headers: upstreamHeaders,
        redirect: "follow",
      },
      options.proxyOpts,
      options.logger
    );
  };

  let fetchResult: Awaited<ReturnType<typeof proxyFetch>>;
  try {
    fetchResult = await doProxyAttempt(Boolean(options.referer));
    // Many IPTV CDNs (e.g. livebox.pro) return HTTP 401/403 when a portal Referer header is sent.
    if (
      options.referer &&
      (fetchResult.response.status === 401 || fetchResult.response.status === 403)
    ) {
      try {
        await fetchResult.response.body?.cancel();
      } catch {
        // Ignore cancel errors
      }
      options.logger?.info("proxy_media_retrying_without_referer", {
        prevStatus: fetchResult.response.status,
        targetUrl: targetUrl.slice(0, 120),
      });
      fetchResult = await doProxyAttempt(false);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    options.logger?.warn("proxy_media_fetch_failed", { targetUrl: targetUrl.slice(0, 120), error: msg });
    return new Response(JSON.stringify({ error: `Upstream stream fetch failed: ${msg}` }), {
      status: 502,
      headers: withCors({ "Content-Type": "application/json" }),
    });
  }

  const upstream = fetchResult.response;
  const contentType = upstream.headers.get("Content-Type") || "application/octet-stream";
  const finalUrl = fetchResult.finalUrl || upstream.url || targetUrl;

  if (upstream.status === 530) {
    let detail = "";
    try {
      detail = (await upstream.text()).slice(0, 120).trim();
    } catch {
      detail = "";
    }
    return new Response(
      JSON.stringify({
        error: `Cloudflare origin DNS error (HTTP 530${detail ? `: ${detail}` : ""}) fetching stream host. Use redirect mode (default) or a working proxy.`,
        upstreamUrl: finalUrl,
      }),
      {
        status: 502,
        headers: withCors({
          "Content-Type": "application/json; charset=utf-8",
          "X-Used-Proxy": fetchResult.usedProxy || "DIRECT",
        }),
      }
    );
  }

  const responseHeaders = withCors();
  responseHeaders.set("Content-Type", contentType);
  responseHeaders.set("X-Used-Proxy", fetchResult.usedProxy || "DIRECT");

  const forwardHeaderNames = ["Content-Range", "Accept-Ranges", "Cache-Control", "ETag", "Last-Modified"];
  for (const name of forwardHeaderNames) {
    const val = upstream.headers.get(name);
    if (val) responseHeaders.set(name, val);
  }

  const rawLen = Number.parseInt(upstream.headers.get("Content-Length") || "", 10);
  const safeToBuffer = !Number.isFinite(rawLen) || rawLen < 2 * 1024 * 1024;

  // Only buffer bounded HLS text manifests for URI rewriting; stream video segments directly.
  if (request.method !== "HEAD" && upstream.ok && safeToBuffer && isM3u8Content(finalUrl, contentType)) {
    const manifestText = await upstream.text();
    if (manifestText.trimStart().startsWith("#EXTM3U")) {
      const origin = new URL(request.url).origin;
      const rewritten = rewriteHlsManifest(
        manifestText,
        finalUrl,
        origin,
        options.passthroughParams
      );
      responseHeaders.set("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
      return new Response(rewritten, {
        status: upstream.status,
        headers: responseHeaders,
      });
    }
    return new Response(manifestText, {
      status: upstream.status,
      headers: responseHeaders,
    });
  }

  const contentLength = upstream.headers.get("Content-Length");
  if (contentLength) {
    responseHeaders.set("Content-Length", contentLength);
  }

  return new Response(upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  });
}

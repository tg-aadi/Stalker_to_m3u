import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { cacheDeletePrefix, cacheGetJson, cachePutJson } from "../src/cache";
import { maskMac, normalizeHost, parseCustomProxyUrl, resolveProxyOptions } from "../src/config";
import { computeStalkerDeviceInfo, generateHardwareVersions, timingSafeEqualStrings } from "../src/crypto";
import { filterAndSortChannels, generateM3U } from "../src/m3u";
import {
  buildGeonodeUrl,
  createChunkedDecoderStream,
  isUsablePoolProxy,
  normalizeGeonodeProxies,
  parseHttpResponseHead,
  parseTextProxyList,
} from "../src/proxy";
import {
  analyzePortalFeatures,
  buildCatchupUrlCandidates,
  buildCatchupUrlFromLive,
  invalidateSession,
} from "../src/stalker";
import { isAllowedUpstreamUrl, proxyMediaStream, rewriteHlsManifest } from "../src/stream";
import { lookupXtreamLiveMeta, saveXtreamCmdMap } from "../src/xtream";
import type { AppEnv, Channel, PortalConfig } from "../src/types";

const samplePortal: PortalConfig = {
  id: "demo",
  name: "Demo Portal",
  host: "portal.example.com:8080",
  protocol: "http",
  mac: "00:1A:79:AA:BB:CC",
  serial: "SN12345",
  deviceId: "DEV1",
  deviceId2: "DEV2",
  stbType: "MAG250",
  apiSignature: "263",
  userAgent: "MAG250-UA",
};

const sampleChannels: Channel[] = [
  {
    id: "1",
    name: "Sky Sports HD",
    cmd: "ffrt http://localhost/ch/101",
    streamId: "101",
    tvgId: "sky.sports",
    genreId: "10",
    groupTitle: "Sports",
    logo: "http://portal.example.com/101.png",
    number: "5",
    hd: true,
    archive: true,
  },
  {
    id: "2",
    name: "CNN News",
    cmd: "ffrt http://localhost/ch/102",
    streamId: "102",
    tvgId: "cnn",
    genreId: "20",
    groupTitle: "News",
    logo: "",
    number: "2",
    hd: false,
  },
  {
    id: "3",
    name: "Adult Channel",
    cmd: "ffrt http://localhost/ch/103",
    streamId: "103",
    tvgId: "",
    genreId: "30",
    groupTitle: "Adult",
    logo: "",
    number: "99",
    hd: true,
  },
];

describe("crypto & config helpers", () => {
  it("normalizes hosts and masks MAC addresses", () => {
    expect(normalizeHost("https://portal.example.com:8443/stalker_portal/")).toEqual({
      host: "portal.example.com:8443",
      protocol: "https",
    });
    expect(maskMac("00:1A:79:AA:BB:CC")).toBe("00:1A:79:**:**:CC");
  });

  it("generates deterministic Stalker hardware versions", async () => {
    const hw = await generateHardwareVersions("00:1A:79:AA:BB:CC", "SN12345");
    expect(hw.hwVersion).toMatch(/^1\.7-BD-[0-9A-F]{2}$/);
    expect(hw.hwVersion2).toMatch(/^[0-9a-f]{32}$/);
  });

  it("compares secrets safely using constant-time SHA-256 comparison", async () => {
    expect(await timingSafeEqualStrings("super-secret", "super-secret")).toBe(true);
    expect(await timingSafeEqualStrings("super-secret", "wrong")).toBe(false);
    expect(await timingSafeEqualStrings("", "super-secret")).toBe(false);
  });

  it("parses authenticated CUSTOM_PROXY_URL and defaults to direct_first mode", () => {
    const node = parseCustomProxyUrl("socks5://alice:s3cr3t@proxy.example.com:1080");
    expect(node?.protocol).toBe("socks5");
    expect(node?.ip).toBe("proxy.example.com");
    expect(node?.port).toBe(1080);
    expect(node?.username).toBe("alice");
    expect(node?.password).toBe("s3cr3t");

    const baseEnv = env as unknown as AppEnv;
    const defaultOpts = resolveProxyOptions(baseEnv, new URL("https://example.com/api/status"), samplePortal);
    expect(defaultOpts.mode).toBe("direct_first");

    const forcedProxy = resolveProxyOptions(baseEnv, new URL("https://example.com/api/status?proxy=1"), samplePortal);
    expect(forcedProxy.mode).toBe("proxy_first");
    expect(forcedProxy.enabled).toBe(true);
    expect(forcedProxy.country).toBe("IN");

    const strictOnly = resolveProxyOptions(baseEnv, new URL("https://example.com/api/status?proxy=only"), samplePortal);
    expect(strictOnly.mode).toBe("proxy_only");
    expect(strictOnly.fallbackDirect).toBe(false);
    expect(strictOnly.country).toBe("IN");

    const forcedDirect = resolveProxyOptions(baseEnv, new URL("https://example.com/api/status?proxy=0"), samplePortal);
    expect(forcedDirect.mode).toBe("direct_only");
    expect(forcedDirect.enabled).toBe(false);
  });
});

describe("M3U generator & filtering", () => {
  it("filters by group, excludeGroup, hdOnly, and sorts by name", () => {
    const filtered = filterAndSortChannels(sampleChannels, {
      type: "live",
      excludeGroup: "adult",
      hdOnly: true,
      sort: "name_asc",
      streamMode: "redirect",
    });
    expect(filtered.map((c) => c.name)).toEqual(["Sky Sports HD"]);
  });

  it("generates M3U with proxy mode, custom UA, VOD, and forwarded params", () => {
    const m3u = generateM3U({
      origin: "https://worker.example.com",
      portal: samplePortal,
      profile: { ip: "1.2.3.4", created: "2026-01-01", storages: { s1: { max_online: 2 } } },
      accountInfo: { end_date: "2027-01-01", tariff_plan: "VIP" },
      clientIp: "9.9.9.9",
      usedProxy: "http://198.51.100.5:8080 (DE)",
      cached: true,
      channels: [sampleChannels[0]],
      vodItems: [
        {
          id: "m1",
          name: "Interstellar",
          cmd: "/media/123.mpg",
          categoryId: "5",
          groupTitle: "Sci-Fi",
          logo: "http://img/m1.jpg",
          year: "2014",
        },
      ],
      options: {
        type: "all",
        streamMode: "proxy",
        useProxy: true,
        proxyCountry: "DE",
        userAgent: "VLC/3.0.20",
        portalId: "demo",
        includeInfo: true,
      },
    });
    expect(m3u).toContain("#EXTM3U");
    expect(m3u).toContain("Portal | Info");
    expect(m3u).toContain('catchup="default"');
    expect(m3u).toContain("#EXTVLCOPT:http-user-agent=VLC/3.0.20");
    expect(m3u).toContain("https://worker.example.com/101.m3u8?portal=demo&mode=proxy&proxy=1&proxy_country=IN&ua=VLC%2F3.0.20");
    expect(m3u).toContain("VOD | Sci-Fi");
    expect(m3u).toContain("/stream/vod/m1.mp4?");
  });
});

describe("HLS & SSRF safeguards", () => {
  it("blocks private and loopback upstream URLs", () => {
    expect(isAllowedUpstreamUrl("http://127.0.0.1:8080/live.m3u8")).toBe(false);
    expect(isAllowedUpstreamUrl("http://169.254.169.254/latest/meta-data")).toBe(false);
    expect(isAllowedUpstreamUrl("http://10.0.0.1/stream")).toBe(false);
    expect(isAllowedUpstreamUrl("http://192.168.1.10/stream")).toBe(false);
    expect(isAllowedUpstreamUrl("ftp://example.com/file")).toBe(false);
    expect(isAllowedUpstreamUrl("https://cdn.example.com/live/master.m3u8")).toBe(true);
  });

  it("rewrites relative HLS segments and KEY URIs through /proxy/segment", () => {
    const manifest = [
      "#EXTM3U",
      '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"',
      "#EXTINF:6.0,",
      "seg001.ts",
    ].join("\n");
    const rewritten = rewriteHlsManifest(
      manifest,
      "https://cdn.example.com/live/index.m3u8",
      "https://worker.example.com",
      { proxy: "1" }
    );
    expect(rewritten).toContain(
      'URI="https://worker.example.com/proxy/segment?u=https%3A%2F%2Fcdn.example.com%2Flive%2Fkey.bin&proxy=1"'
    );
    expect(rewritten).toContain(
      "https://worker.example.com/proxy/segment?u=https%3A%2F%2Fcdn.example.com%2Flive%2Fseg001.ts&proxy=1"
    );
  });
});

describe("Geonode proxy helpers & HTTP tunnel parsers", () => {
  it("normalizes and sorts Geonode proxy list entries", () => {
    const nodes = normalizeGeonodeProxies(
      [
        {
          ip: "198.51.100.1",
          port: "8080",
          protocols: ["http"],
          country: "us",
          upTime: 95,
          responseTime: 300,
        },
        {
          ip: "198.51.100.2",
          port: "1080",
          protocols: ["socks5"],
          country: "de",
          upTime: 99,
          responseTime: 100,
        },
        {
          ip: "198.51.100.3",
          port: "3128",
          protocols: ["http"],
          country: "nl",
          upTime: 98,
          responseTime: 120,
        },
      ],
      "http",
      70
    );
    expect(nodes.map((n) => n.ip)).toEqual(["198.51.100.3", "198.51.100.1"]);
  });

  it("builds Geonode API URL with protocol and country filters", () => {
    const url = buildGeonodeUrl(
      { apiUrl: "https://proxylist.geonode.com/api/proxy-list", protocol: "http", country: "in" },
      40
    );
    expect(url).toContain("limit=40");
    expect(url).toContain("protocols=http");
    expect(url).toContain("country=IN");
    expect(url).toContain("sort_by=latency");
    expect(url).toContain("sort_type=asc");
  });

  it("parses raw HTTP/1.1 response head", () => {
    const head = parseHttpResponseHead(
      "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nX-Test: alpha\r\n"
    );
    expect(head.status).toBe(200);
    expect(head.statusText).toBe("OK");
    expect(head.headers.get("content-type")).toBe("application/json");
    expect(head.headers.get("x-test")).toBe("alpha");
  });

  it("decodes HTTP chunked transfer streams", async () => {
    const encoded = new TextEncoder().encode("5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n");
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoded.subarray(0, 7));
        controller.enqueue(encoded.subarray(7));
        controller.close();
      },
    }).pipeThrough(createChunkedDecoderStream());

    const text = await new Response(stream).text();
    expect(text).toBe("hello world");
  });

  it("parses Proxifly plain-text proxy lists with protocol/country filtering and dedupe", () => {
    const sampleText = [
      "# Proxifly sample",
      "http://103.1.2.3:8080",
      "http://103.1.2.3:8080",
      "socks5://103.176.187.228:9090",
      "socks4://103.5.6.7:4145",
      "https://103.8.9.10:8443",
      "invalid-line",
    ].join("\n");
    const sourceUrl =
      "https://raw.githubusercontent.com/proxifly/free-proxy-list/refs/heads/main/proxies/countries/IN/data.txt";

    const allIn = parseTextProxyList(sampleText, { sourceUrl, sourceLabel: "proxifly" });
    expect(allIn).toHaveLength(4);
    expect(allIn.every((n) => n.country === "IN" && n.source === "proxifly")).toBe(true);

    const socks4Only = parseTextProxyList(sampleText, {
      sourceUrl,
      sourceLabel: "proxifly",
      preferredProtocol: "socks4",
      countryFilter: "IN",
    });
    expect(socks4Only.map((n) => `${n.protocol}://${n.ip}:${n.port}`)).toEqual(["socks4://103.5.6.7:4145"]);

    const wrongCountry = parseTextProxyList(sampleText, {
      sourceUrl,
      sourceLabel: "proxifly",
      countryFilter: "US",
    });
    expect(wrongCountry).toEqual([]);

    const baseEnv = env as unknown as AppEnv;
    const proxiflyOpts = resolveProxyOptions(
      baseEnv,
      new URL("https://example.com/api/proxies?source=proxifly"),
      null
    );
    expect(proxiflyOpts.source).toBe("proxifly");
    expect(proxiflyOpts.extraUrls?.[0]).toContain("proxifly/free-proxy-list");

    expect(isUsablePoolProxy({ country: "IN", port: 8080 })).toBe(true);
    expect(isUsablePoolProxy({ country: "IN", port: 1080 })).toBe(true);
    expect(isUsablePoolProxy({ country: "IN", port: 80 })).toBe(false);
    expect(isUsablePoolProxy({ country: "US", port: 8080 })).toBe(false);

    const pinnedPortal: PortalConfig = {
      ...samplePortal,
      proxyMode: "proxy_only",
      preferredProxy: allIn[0],
    };
    const pinnedOpts = resolveProxyOptions(
      baseEnv,
      new URL("https://example.com/api/status?proxy=1"),
      pinnedPortal
    );
    expect(pinnedOpts.mode).toBe("proxy_only");
    expect(pinnedOpts.strictPinned).toBe(true);
    expect(pinnedOpts.fallbackDirect).toBe(false);
  });
});

describe("Workers runtime KV & HTTP endpoints", () => {
  it("stores and retrieves JSON in STALKER_KV and handles missing keys", async () => {
    const appEnv = env as unknown as AppEnv;
    expect(await cacheGetJson(appEnv, "missing-key")).toBeNull();
    await cachePutJson(appEnv, "test-key", { hello: "edge" }, 120);
    expect(await cacheGetJson<{ hello: string }>(appEnv, "test-key")).toEqual({ hello: "edge" });
  });

  it("serves futuristic HTML dashboard at /", async () => {
    const resp = await exports.default.fetch("https://example.com/");
    expect(resp.status).toBe(200);
    expect(resp.headers.get("content-type")).toContain("text/html");
    const html = await resp.text();
    expect(html).toContain("STALKER // NEXUS");
    expect(html).toContain("proxylist.geonode.com/api/proxy-list");
  });

  it("serves /health with proxy and KV status", async () => {
    const resp = await exports.default.fetch("https://example.com/health");
    expect(resp.status).toBe(200);
    const data = (await resp.json()) as Record<string, unknown>;
    expect(data.ok).toBe(true);
    expect(data.kvBound).toBe(true);
    expect(data.proxySource).toBe("https://proxylist.geonode.com/api/proxy-list");
  });

  it("handles CORS preflight OPTIONS requests", async () => {
    const resp = await exports.default.fetch("https://example.com/api/channels", { method: "OPTIONS" });
    expect(resp.status).toBe(204);
    expect(resp.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("rejects malformed /api/portals POST and supports saving & listing KV portals", async () => {
    const bad = await exports.default.fetch("https://example.com/api/portals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Missing creds" }),
    });
    expect(bad.status).toBe(400);

    const create = await exports.default.fetch("https://example.com/api/portals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "test-portal",
        name: "Test Portal",
        host: "demo.example.com:8080",
        mac: "00:1A:79:11:22:33",
      }),
    });
    expect(create.status).toBe(201);

    const list = await exports.default.fetch("https://example.com/api/portals");
    const json = (await list.json()) as { portals: Array<{ id: string; macMasked: string }> };
    const found = json.portals.find((p) => p.id === "test-portal");
    expect(found?.macMasked).toBe("00:1A:79:**:**:33");
  });

  it("saves, lists, pins, unpins, and deletes IN-only proxy hits in STALKER_KV", async () => {
    const rejectedResp = await exports.default.fetch("https://example.com/api/hits", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "portal",
        portalId: "test-portal",
        proxy: {
          id: "p-de",
          ip: "198.51.100.11",
          port: 8080,
          protocol: "http",
          protocols: ["http"],
          country: "DE",
          city: "Berlin",
          anonymityLevel: "elite",
          latency: 80,
          responseTime: 120,
          speed: 500,
          upTime: 96,
          lastChecked: 1700000000,
        },
      }),
    });
    expect(rejectedResp.status).toBe(400);

    const saveResp = await exports.default.fetch("https://example.com/api/hits", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "portal",
        portalId: "test-portal",
        portalName: "Test Portal",
        portalHost: "demo.example.com:8080",
        macMasked: "00:1A:79:**:**:33",
        status: 200,
        durationMs: 245,
        tokenReceived: true,
        expires: "2027-06-01",
        proxy: {
          id: "p1",
          ip: "198.51.100.10",
          port: 8080,
          protocol: "http",
          protocols: ["http"],
          country: "IN",
          city: "Mumbai",
          anonymityLevel: "elite",
          latency: 80,
          responseTime: 120,
          speed: 500,
          upTime: 96,
          lastChecked: 1700000000,
        },
      }),
    });
    expect(saveResp.status).toBe(201);
    const savedData = (await saveResp.json()) as { ok: boolean; hit: { id: string } };
    expect(savedData.ok).toBe(true);

    const listResp = await exports.default.fetch("https://example.com/api/hits");
    const listData = (await listResp.json()) as { count: number; hits: Array<{ id: string; durationMs: number }> };
    expect(listData.count).toBeGreaterThanOrEqual(1);
    expect(listData.hits[0].id).toBe(savedData.hit.id);

    // Pin the hit proxy to test-portal
    const pinResp = await exports.default.fetch("https://example.com/api/hits/pin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ portalId: "test-portal", hitId: savedData.hit.id }),
    });
    expect(pinResp.status).toBe(200);
    const pinJson = (await pinResp.json()) as { ok: boolean; pinnedProxy: string };
    expect(pinJson.pinnedProxy).toContain("198.51.100.10:8080");

    // Verify /api/portals reflects the pinned proxy
    const portalsResp = await exports.default.fetch("https://example.com/api/portals");
    const portalsData = (await portalsResp.json()) as { portals: Array<{ id: string; preferredProxy: string | null }> };
    expect(portalsData.portals.find((p) => p.id === "test-portal")?.preferredProxy).toContain("198.51.100.10:8080");

    // Unpin & delete
    const unpinResp = await exports.default.fetch("https://example.com/api/hits/unpin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ portalId: "test-portal" }),
    });
    expect(unpinResp.status).toBe(200);

    const delResp = await exports.default.fetch(
      `https://example.com/api/hits?id=${encodeURIComponent(savedData.hit.id)}`,
      { method: "DELETE" }
    );
    expect(delResp.status).toBe(200);
    expect(((await delResp.json()) as { ok: boolean }).ok).toBe(true);
  });

  it("blocks disallowed target URLs on /api/proxies/test and /api/proxies/scan", async () => {
    const testResp = await exports.default.fetch(
      "https://example.com/api/proxies/test?ip=198.51.100.10&port=8080&target=http://127.0.0.1:8080/"
    );
    expect(testResp.status).toBe(400);

    const scanResp = await exports.default.fetch("https://example.com/api/proxies/scan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "connectivity", targetUrl: "http://169.254.169.254/latest/meta-data" }),
    });
    expect(scanResp.status).toBe(400);
  });

  it("auto-computes Stalker device IDs from MAC and supports PATCH/DELETE /api/portals", async () => {
    const info = await computeStalkerDeviceInfo("00:1A:79:11:22:33");
    expect(info.snCut).toHaveLength(13);
    expect(info.deviceId).toMatch(/^[0-9A-F]{64}$/);
    expect(info.deviceId2).toBe(info.deviceId);
    expect(info.signature).toMatch(/^[0-9A-F]{64}$/);

    const patchResp = await exports.default.fetch("https://example.com/api/portals", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "test-portal",
        apiPath: "/portal.php",
        uaProfile: "tivimate",
        channelSyncMode: "ordered",
        usePost: true,
        skipSecondHandshake: true,
      }),
    });
    expect(patchResp.status).toBe(200);
    const patched = (await patchResp.json()) as {
      ok: boolean;
      portal: { apiPath: string; uaProfile: string; channelSyncMode: string; usePost: boolean; skipSecondHandshake: boolean };
    };
    expect(patched.ok).toBe(true);
    expect(patched.portal.apiPath).toBe("/portal.php");
    expect(patched.portal.uaProfile).toBe("tivimate");
    expect(patched.portal.channelSyncMode).toBe("ordered");
    expect(patched.portal.usePost).toBe(true);
    expect(patched.portal.skipSecondHandshake).toBe(true);

    const delResp = await exports.default.fetch("https://example.com/api/portals?id=test-portal", {
      method: "DELETE",
    });
    expect(delResp.status).toBe(200);
    expect(((await delResp.json()) as { ok: boolean }).ok).toBe(true);

    const listResp = await exports.default.fetch("https://example.com/api/portals");
    const listData = (await listResp.json()) as { portals: Array<{ id: string }> };
    expect(listData.portals.some((p) => p.id === "test-portal")).toBe(false);
  });

  it("exposes Xtream Codes player_api.php and dashboard Watch player + Xtream card", async () => {
    const dashResp = await exports.default.fetch("https://example.com/");
    const html = await dashResp.text();
    expect(html).toContain("Xtream Codes Login");
    expect(html).toContain("playInBrowser");

    const xtResp = await exports.default.fetch("https://example.com/player_api.php?username=default&password=any");
    expect(xtResp.status).toBe(400);
    const xtJson = (await xtResp.json()) as { error: string };
    expect(xtJson.error).toContain("No Stalker-Portal configured");

    const m3uAliasResp = await exports.default.fetch("https://example.com/vod.m3u");
    expect(m3uAliasResp.status).toBe(400);
  });

  it("emits catchup-source in M3U, builds catchup URLs, and handles L1+KV cache invalidation", async () => {
    const m3u = generateM3U({
      origin: "https://worker.example.com",
      portal: samplePortal,
      profile: {},
      accountInfo: {},
      clientIp: "1.1.1.1",
      channels: [sampleChannels[0]],
      options: { type: "live", streamMode: "proxy", portalId: "demo", includeInfo: false },
    });
    expect(m3u).toContain('catchup="default"');
    expect(m3u).toContain('catchup-days="7"');
    expect(m3u).toContain("https://worker.example.com/catchup/101.m3u8?portal=demo&mode=proxy&utc={utc}&lutc={lutc}&duration={duration}&ch_id=1");

    const hoursChannel: Channel = { ...sampleChannels[0], archiveDuration: 72 };
    const m3uHours = generateM3U({
      origin: "https://worker.example.com",
      portal: samplePortal,
      profile: {},
      accountInfo: {},
      clientIp: "1.1.1.1",
      channels: [hoursChannel],
      options: { type: "live", streamMode: "redirect", portalId: "demo", includeInfo: false },
    });
    expect(m3uHours).toContain('catchup-days="3"');

    const cu = buildCatchupUrlFromLive("https://cdn.example.com/live/101/index.m3u8?token=abc", 1700000000, 1700003600, 1800);
    expect(cu).toContain("token=abc");
    expect(cu).toContain("/timeshift_abs-1700000000.m3u8");

    const flussonicAll = buildCatchupUrlCandidates("https://cdn.example.com/live/101/index.m3u8?token=abc", 1700000000, 1700003600, 1800);
    expect(flussonicAll.length).toBeGreaterThanOrEqual(6);
    expect(flussonicAll.some((u) => u.includes("/archive-1700000000-1800.m3u8") && u.includes("token=abc"))).toBe(true);
    expect(flussonicAll.some((u) => u.includes("/mono-1700000000-1800.m3u8") && u.includes("token=abc"))).toBe(true);
    expect(flussonicAll.some((u) => u.includes("/index-1700000000-1800.m3u8"))).toBe(true);
    expect(flussonicAll.some((u) => u.includes("utc=1700000000"))).toBe(true);

    const xtCu = buildCatchupUrlFromLive("http://cdn.example.com:8080/live/alice/secret/101.ts", 1700000000, 1700003600, 3600);
    expect(xtCu).toContain("/timeshift/alice/secret/60/2023-11-14:22-13/101.ts");

    const genericCu = buildCatchupUrlFromLive("http://cdn.example.com:8080/play/live.php?stream=101", 1700000000, 1700003600, 1800);
    expect(genericCu).toContain("utc=1700000000");
    expect(genericCu).toContain("lutc=1700003600");
    expect(genericCu).toContain("duration=1800");

    const analyzeResp = await exports.default.fetch("https://example.com/api/portals/analyze", { method: "POST" });
    expect(analyzeResp.status).toBe(404);

    const tsResp = await exports.default.fetch("https://example.com/timeshift/default/any/60/2026-12-30:10-00/101.ts");
    expect(tsResp.status).toBe(400);

    const appEnv = env as unknown as AppEnv;
    await cachePutJson(appEnv, "portal:abc:epg:1", [{ name: "Show" }], 120);
    expect(await cacheGetJson(appEnv, "portal:abc:epg:1")).toEqual([{ name: "Show" }]);
    await cacheDeletePrefix(appEnv, "portal:abc:");
    expect(await cacheGetJson(appEnv, "portal:abc:epg:1")).toBeNull();
  });

  it("isolates L1 cache mutations and clears session:pin:* in invalidateSession", async () => {
    const appEnv = env as unknown as AppEnv;
    await cachePutJson(appEnv, "portal:mut:obj", { list: ["a"] }, 120);
    const first = await cacheGetJson<{ list: string[] }>(appEnv, "portal:mut:obj");
    first?.list.push("corrupted");
    const second = await cacheGetJson<{ list: string[] }>(appEnv, "portal:mut:obj");
    expect(second?.list).toEqual(["a"]);

    await cachePutJson(appEnv, "portal:sess1:session:pin:http:1.2.3.4:8080", { token: "t1" }, 120);
    await cachePutJson(appEnv, "portal:sess1:session:direct", { token: "t2" }, 120);
    await invalidateSession(appEnv, "sess1");
    expect(await cacheGetJson(appEnv, "portal:sess1:session:pin:http:1.2.3.4:8080")).toBeNull();
    expect(await cacheGetJson(appEnv, "portal:sess1:session:direct")).toBeNull();
  });

  it("supports backwards-compatible lookupXtreamLiveMeta for legacy string and structured JSON entries", async () => {
    const appEnv = env as unknown as AppEnv;
    await saveXtreamCmdMap(appEnv, null, "xtest", "live", {
      "10": "ffmpeg http://localhost/ch/23318_",
      "20": JSON.stringify({ id: "8", streamId: "2152", cmd: "ffrt http://localhost/ch/2152" }),
    });
    expect(await lookupXtreamLiveMeta(appEnv, "xtest", "10")).toEqual({
      id: "10",
      streamId: "23318_",
      cmd: "ffmpeg http://localhost/ch/23318_",
    });
    expect(await lookupXtreamLiveMeta(appEnv, "xtest", "20")).toEqual({
      id: "8",
      streamId: "2152",
      cmd: "ffrt http://localhost/ch/2152",
    });
  });

  it("retries without Referer on HTTP 401 and converts HTTP 530 into descriptive 502 JSON", async () => {
    const appEnv = env as unknown as AppEnv;
    const origFetch = globalThis.fetch;
    try {
      const seenReferers: Array<string | null> = [];
      globalThis.fetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
        const hdrs = new Headers(init?.headers);
        const ref = hdrs.get("Referer");
        seenReferers.push(ref);
        if (ref) return new Response("Unauthorized", { status: 401 });
        return new Response("OK-STREAM", { status: 200, headers: { "Content-Type": "video/mp2t" } });
      };
      const okResp = await proxyMediaStream(
        appEnv,
        { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
        new Request("https://worker.example.com/101.m3u8"),
        "https://cdn.example.com/live/101.ts",
        {
          userAgent: "MAG250",
          referer: "http://portal.example.com/c/",
          proxyOpts: {
            enabled: false,
            mode: "direct_only",
            apiUrl: "https://example.com",
            protocol: "http",
            country: "IN",
            minUptime: 0,
            maxAttempts: 1,
            timeoutMs: 3000,
            cacheTtl: 60,
            fallbackDirect: false,
          },
          passthroughParams: {},
        }
      );
      expect(okResp.status).toBe(200);
      expect(seenReferers).toEqual(["http://portal.example.com/c/", null]);

      globalThis.fetch = async () =>
        new Response("error code: 1016", {
          status: 530,
          headers: { "Content-Type": "text/plain", "Content-Length": "16" },
        });
      const errResp = await proxyMediaStream(
        appEnv,
        { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
        new Request("https://worker.example.com/101.m3u8"),
        "https://bad_host.example.com/live/101.m3u8",
        {
          userAgent: "MAG250",
          proxyOpts: {
            enabled: false,
            mode: "direct_only",
            apiUrl: "https://example.com",
            protocol: "http",
            country: "IN",
            minUptime: 0,
            maxAttempts: 1,
            timeoutMs: 3000,
            cacheTtl: 60,
            fallbackDirect: false,
          },
          passthroughParams: {},
        }
      );
      expect(errResp.status).toBe(502);
      const errJson = (await errResp.json()) as { error: string };
      expect(errJson.error).toContain("HTTP 530");
      expect(errJson.error).toContain("1016");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("reports per-step errors in analyzePortalFeatures instead of silently swallowing failures", async () => {
    const appEnv = env as unknown as AppEnv;
    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.includes("action=handshake")) {
          return new Response(JSON.stringify({ js: { token: "tok123" } }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (u.includes("action=get_profile") || u.includes("action=get_main_info")) {
          return new Response(JSON.stringify({ js: {} }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("Forbidden", { status: 403, statusText: "Forbidden" });
      };
      const report = await analyzePortalFeatures(
        appEnv,
        null,
        { ...samplePortal, id: "err-portal", apiPath: "/portal.php", skipSecondHandshake: true },
        "err-portal-key",
        {
          enabled: false,
          mode: "direct_only",
          apiUrl: "https://example.com",
          protocol: "http",
          country: "IN",
          minUptime: 0,
          maxAttempts: 1,
          timeoutMs: 3000,
          cacheTtl: 60,
          fallbackDirect: false,
        }
      );
      expect(report.ok).toBe(false);
      expect(report.channelsError).toContain("403");
      expect(report.vodError).toContain("403");
      expect(report.seriesError).toContain("403");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("never deletes config:portals, proxy:hits, or proxy:pinned_portals during cache purge", async () => {
    const appEnv = env as unknown as AppEnv;
    await cachePutJson(appEnv, "config:portals", [{ id: "keep", name: "Keep", host: "keep.example.com", mac: "00:1A:79:00:00:01" }], 3600);
    await cachePutJson(appEnv, "proxy:hits", [{ id: "h1" }], 3600);
    await cachePutJson(appEnv, "proxy:pinned_portals", { keep: { ip: "1.2.3.4", port: 8080 } }, 3600);
    await cachePutJson(appEnv, "portal:keep:channels:v2", { channels: [1] }, 3600);
    await cachePutJson(appEnv, "proxies:v4:all:http:IN:0", [{ ip: "1.2.3.4" }], 3600);

    await cacheDeletePrefix(appEnv, "");
    expect(await cacheGetJson(appEnv, "config:portals")).not.toBeNull();
    expect(await cacheGetJson(appEnv, "proxy:hits")).not.toBeNull();
    expect(await cacheGetJson(appEnv, "proxy:pinned_portals")).not.toBeNull();
    expect(await cacheGetJson(appEnv, "portal:keep:channels:v2")).toBeNull();
    expect(await cacheGetJson(appEnv, "proxies:v4:all:http:IN:0")).toBeNull();

    await cachePutJson(appEnv, "portal:keep:vod:test", { items: [1] }, 3600);
    await cachePutJson(appEnv, "proxies:v4:all:socks5:IN:0", [{ ip: "5.6.7.8" }], 3600);
    const purgeResp = await exports.default.fetch("https://example.com/api/cache/purge?portal=keep&all=1", { method: "POST" });
    expect(purgeResp.status).toBe(200);
    expect(await cacheGetJson(appEnv, "config:portals")).not.toBeNull();
    expect(await cacheGetJson(appEnv, "proxy:hits")).not.toBeNull();
    expect(await cacheGetJson(appEnv, "proxy:pinned_portals")).not.toBeNull();
    expect(await cacheGetJson(appEnv, "portal:keep:vod:test")).toBeNull();
    expect(await cacheGetJson(appEnv, "proxies:v4:all:socks5:IN:0")).toBeNull();
  });
});

import { cacheGetJson, cachePutJson } from "./cache";
import type { AppEnv, ProxyNode, SavedHit } from "./types";

const KV_HITS_KEY = "proxy:hits";
const HITS_TTL_SECONDS = 365 * 24 * 60 * 60;
const MAX_SAVED_HITS = 200;

export function isIndianProxy(proxy?: ProxyNode | null): boolean {
  if (!proxy) return false;
  const c = (proxy.country || "").trim().toUpperCase();
  return c === "IN" || c === "CUSTOM";
}

export function makeHitId(portalKey: string, protocol: string, ip: string, port: number): string {
  return `${portalKey}:${protocol}:${ip}:${port}`;
}

export async function listSavedHits(env: AppEnv): Promise<SavedHit[]> {
  const hits = await cacheGetJson<SavedHit[]>(env, KV_HITS_KEY);
  if (!Array.isArray(hits)) return [];
  return hits
    .filter((h) => isIndianProxy(h?.proxy))
    .sort((a, b) => {
      // Prefer portal hits over connectivity hits, then fastest latency, then newest
      if (a.mode !== b.mode) return a.mode === "portal" ? -1 : 1;
      if (a.durationMs !== b.durationMs) return a.durationMs - b.durationMs;
      return b.verifiedAt - a.verifiedAt;
    });
}

export async function saveHits(env: AppEnv, incoming: SavedHit[]): Promise<SavedHit[]> {
  const validIncoming = incoming
    .filter((h) => isIndianProxy(h?.proxy))
    .map((h) => ({ ...h, proxy: { ...h.proxy, country: (h.proxy.country || "").toUpperCase() } }));
  if (validIncoming.length === 0) return listSavedHits(env);
  const existing = await listSavedHits(env);
  const map = new Map<string, SavedHit>();
  for (const h of existing) {
    map.set(h.id, h);
  }
  for (const h of validIncoming) {
    map.set(h.id, h);
  }
  const merged = Array.from(map.values())
    .sort((a, b) => {
      if (a.mode !== b.mode) return a.mode === "portal" ? -1 : 1;
      if (a.durationMs !== b.durationMs) return a.durationMs - b.durationMs;
      return b.verifiedAt - a.verifiedAt;
    })
    .slice(0, MAX_SAVED_HITS);

  await cachePutJson(env, KV_HITS_KEY, merged, HITS_TTL_SECONDS);
  return merged;
}

export async function saveHit(env: AppEnv, hit: SavedHit): Promise<SavedHit[]> {
  return saveHits(env, [hit]);
}

export async function deleteSavedHit(env: AppEnv, id: string): Promise<boolean> {
  const existing = await listSavedHits(env);
  const next = existing.filter((h) => h.id !== id);
  if (next.length === existing.length) return false;
  await cachePutJson(env, KV_HITS_KEY, next, HITS_TTL_SECONDS);
  return true;
}

export async function clearSavedHits(env: AppEnv): Promise<number> {
  const existing = await listSavedHits(env);
  await cachePutJson(env, KV_HITS_KEY, [], HITS_TTL_SECONDS);
  return existing.length;
}

const KV_PINNED_PROXIES_KEY = "proxy:pinned_portals";

export async function listPinnedProxies(env: AppEnv): Promise<Record<string, ProxyNode>> {
  const map = await cacheGetJson<Record<string, ProxyNode>>(env, KV_PINNED_PROXIES_KEY);
  if (!map || typeof map !== "object") return {};
  const filtered: Record<string, ProxyNode> = {};
  for (const [k, v] of Object.entries(map)) {
    if (isIndianProxy(v)) {
      filtered[k] = v;
    }
  }
  return filtered;
}

export async function getPinnedProxy(
  env: AppEnv,
  portalId: string
): Promise<ProxyNode | null> {
  const map = await listPinnedProxies(env);
  return map[portalId] ?? null;
}

export async function setPinnedProxy(
  env: AppEnv,
  portalId: string,
  proxy: ProxyNode
): Promise<void> {
  if (!isIndianProxy(proxy)) {
    throw new Error(`Only Indian (IN) proxies can be pinned (got ${proxy.country || "unknown"})`);
  }
  const map = await listPinnedProxies(env);
  map[portalId] = { ...proxy, country: (proxy.country || "IN").toUpperCase() };
  await cachePutJson(env, KV_PINNED_PROXIES_KEY, map, HITS_TTL_SECONDS);
}

export async function clearPinnedProxy(env: AppEnv, portalId: string): Promise<boolean> {
  const raw = (await cacheGetJson<Record<string, ProxyNode>>(env, KV_PINNED_PROXIES_KEY)) || {};
  if (!(portalId in raw)) return false;
  delete raw[portalId];
  await cachePutJson(env, KV_PINNED_PROXIES_KEY, raw, HITS_TTL_SECONDS);
  return true;
}

export async function pruneNonIndianHits(env: AppEnv): Promise<{ removedHits: number; removedPinned: number }> {
  const rawHits = (await cacheGetJson<SavedHit[]>(env, KV_HITS_KEY)) || [];
  const keptHits = Array.isArray(rawHits) ? rawHits.filter((h) => isIndianProxy(h?.proxy)) : [];
  const removedHits = Math.max(0, (Array.isArray(rawHits) ? rawHits.length : 0) - keptHits.length);
  if (removedHits > 0) {
    await cachePutJson(env, KV_HITS_KEY, keptHits, HITS_TTL_SECONDS);
  }

  const rawPinned = (await cacheGetJson<Record<string, ProxyNode>>(env, KV_PINNED_PROXIES_KEY)) || {};
  const keptPinned: Record<string, ProxyNode> = {};
  let removedPinned = 0;
  for (const [k, v] of Object.entries(rawPinned)) {
    if (isIndianProxy(v)) {
      keptPinned[k] = v;
    } else {
      removedPinned += 1;
    }
  }
  if (removedPinned > 0) {
    await cachePutJson(env, KV_PINNED_PROXIES_KEY, keptPinned, HITS_TTL_SECONDS);
  }

  return { removedHits, removedPinned };
}

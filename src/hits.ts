import { cacheGetJson, cachePutJson } from "./cache";
import type { AppEnv, SavedHit } from "./types";

const KV_HITS_KEY = "proxy:hits";
const HITS_TTL_SECONDS = 365 * 24 * 60 * 60;
const MAX_SAVED_HITS = 200;

export function makeHitId(portalKey: string, protocol: string, ip: string, port: number): string {
  return `${portalKey}:${protocol}:${ip}:${port}`;
}

export async function listSavedHits(env: AppEnv): Promise<SavedHit[]> {
  const hits = await cacheGetJson<SavedHit[]>(env, KV_HITS_KEY);
  if (!Array.isArray(hits)) return [];
  return hits.sort((a, b) => {
    // Prefer portal hits over connectivity hits, then fastest latency, then newest
    if (a.mode !== b.mode) return a.mode === "portal" ? -1 : 1;
    if (a.durationMs !== b.durationMs) return a.durationMs - b.durationMs;
    return b.verifiedAt - a.verifiedAt;
  });
}

export async function saveHits(env: AppEnv, incoming: SavedHit[]): Promise<SavedHit[]> {
  if (incoming.length === 0) return listSavedHits(env);
  const existing = await listSavedHits(env);
  const map = new Map<string, SavedHit>();
  for (const h of existing) {
    map.set(h.id, h);
  }
  for (const h of incoming) {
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

export async function listPinnedProxies(env: AppEnv): Promise<Record<string, import("./types").ProxyNode>> {
  const map = await cacheGetJson<Record<string, import("./types").ProxyNode>>(env, KV_PINNED_PROXIES_KEY);
  return map && typeof map === "object" ? map : {};
}

export async function getPinnedProxy(
  env: AppEnv,
  portalId: string
): Promise<import("./types").ProxyNode | null> {
  const map = await listPinnedProxies(env);
  return map[portalId] ?? null;
}

export async function setPinnedProxy(
  env: AppEnv,
  portalId: string,
  proxy: import("./types").ProxyNode
): Promise<void> {
  const map = await listPinnedProxies(env);
  map[portalId] = proxy;
  await cachePutJson(env, KV_PINNED_PROXIES_KEY, map, HITS_TTL_SECONDS);
}

export async function clearPinnedProxy(env: AppEnv, portalId: string): Promise<boolean> {
  const map = await listPinnedProxies(env);
  if (!(portalId in map)) return false;
  delete map[portalId];
  await cachePutJson(env, KV_PINNED_PROXIES_KEY, map, HITS_TTL_SECONDS);
  return true;
}

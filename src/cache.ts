import type { AppEnv } from "./types";

export interface CacheResult<T> {
  value: T;
  hit: boolean;
}

const L1_MAX_ENTRIES = 200;
const l1Cache = new Map<string, { json: string; expiresAt: number }>();

function l1Get<T>(key: string): T | null {
  const entry = l1Cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    l1Cache.delete(key);
    return null;
  }
  try {
    return JSON.parse(entry.json) as T;
  } catch {
    l1Cache.delete(key);
    return null;
  }
}

function l1Set<T>(key: string, value: T, ttlSeconds: number): void {
  if (ttlSeconds <= 0) return;
  let json: string;
  try {
    json = JSON.stringify(value);
  } catch {
    return;
  }
  // Skip caching huge blobs (>2 MB) in isolate RAM to keep memory pressure low
  if (json.length > 2 * 1024 * 1024) {
    l1Cache.delete(key);
    return;
  }
  if (l1Cache.has(key)) {
    l1Cache.delete(key);
  } else if (l1Cache.size >= L1_MAX_ENTRIES) {
    const oldestKey = l1Cache.keys().next().value;
    if (oldestKey !== undefined) l1Cache.delete(oldestKey);
  }
  // Keep L1 shorter than KV (max 120s) so multi-isolate updates stay fresh
  const l1TtlMs = Math.min(ttlSeconds, 120) * 1000;
  l1Cache.set(key, { json, expiresAt: Date.now() + l1TtlMs });
}

function getKv(env: AppEnv): KVNamespace | null {
  return env.STALKER_KV ?? null;
}

export async function cacheGetJson<T>(env: AppEnv, key: string): Promise<T | null> {
  const mem = l1Get<T>(key);
  if (mem !== null) return mem;

  const kv = getKv(env);
  if (!kv) return null;
  try {
    const raw = await kv.get(key, "json");
    if (raw !== null && raw !== undefined) {
      l1Set(key, raw, 90);
    }
    return (raw as T | null) ?? null;
  } catch {
    return null;
  }
}

export async function cachePutJson<T>(
  env: AppEnv,
  key: string,
  value: T,
  ttlSeconds: number
): Promise<void> {
  l1Set(key, value, ttlSeconds);
  const kv = getKv(env);
  if (!kv) return;
  const expirationTtl = Math.max(60, Math.floor(ttlSeconds));
  try {
    await kv.put(key, JSON.stringify(value), { expirationTtl });
  } catch {
    // Non-fatal: cache write failures should not break request serving.
  }
}

export async function cacheDelete(env: AppEnv, key: string): Promise<void> {
  l1Cache.delete(key);
  const kv = getKv(env);
  if (!kv) return;
  try {
    await kv.delete(key);
  } catch {
    // Ignore KV delete errors.
  }
}

const PROTECTED_KV_PREFIXES = ["config:", "proxy:hits", "proxy:pinned_portals"];

function isProtectedKvKey(key: string): boolean {
  return PROTECTED_KV_PREFIXES.some((p) => key.startsWith(p));
}

export async function cacheDeletePrefix(env: AppEnv, prefix: string): Promise<number> {
  for (const k of Array.from(l1Cache.keys())) {
    if (!isProtectedKvKey(k) && (!prefix || k.startsWith(prefix))) {
      l1Cache.delete(k);
    }
  }
  const kv = getKv(env);
  if (!kv) return 0;
  let deleted = 0;
  try {
    let cursor: string | undefined;
    do {
      const list = await kv.list({ prefix, cursor, limit: 100 });
      const targets = list.keys.filter((k) => !isProtectedKvKey(k.name));
      await Promise.all(targets.map((k) => kv.delete(k.name)));
      deleted += targets.length;
      cursor = list.list_complete ? undefined : list.cursor;
    } while (cursor);
  } catch {
    // Ignore KV list/delete errors.
  }
  return deleted;
}

export async function withJsonCache<T>(
  env: AppEnv,
  ctx: ExecutionContext | null,
  key: string,
  ttlSeconds: number,
  bypass: boolean,
  producer: () => Promise<T>,
  shouldCache: (val: T) => boolean = () => true
): Promise<CacheResult<T>> {
  if (!bypass && ttlSeconds > 0) {
    const cached = await cacheGetJson<T>(env, key);
    if (cached !== null) {
      return { value: cached, hit: true };
    }
  }
  const fresh = await producer();
  if (ttlSeconds > 0 && shouldCache(fresh)) {
    const write = cachePutJson(env, key, fresh, ttlSeconds);
    if (ctx) {
      ctx.waitUntil(write);
    } else {
      await write;
    }
  }
  return { value: fresh, hit: false };
}

export function portalCachePrefix(portalKey: string): string {
  return `portal:${portalKey}:`;
}

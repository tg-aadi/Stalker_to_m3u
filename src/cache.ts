import type { AppEnv } from "./types";

export interface CacheResult<T> {
  value: T;
  hit: boolean;
}

function getKv(env: AppEnv): KVNamespace | null {
  return env.STALKER_KV ?? null;
}

export async function cacheGetJson<T>(env: AppEnv, key: string): Promise<T | null> {
  const kv = getKv(env);
  if (!kv) return null;
  try {
    const raw = await kv.get(key, "json");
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
  const kv = getKv(env);
  if (!kv) return;
  try {
    await kv.delete(key);
  } catch {
    // Ignore KV delete errors.
  }
}

export async function cacheDeletePrefix(env: AppEnv, prefix: string): Promise<number> {
  const kv = getKv(env);
  if (!kv) return 0;
  let deleted = 0;
  try {
    let cursor: string | undefined;
    do {
      const list = await kv.list({ prefix, cursor, limit: 100 });
      await Promise.all(list.keys.map((k) => kv.delete(k.name)));
      deleted += list.keys.length;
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

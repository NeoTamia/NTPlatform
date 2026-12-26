/**
 * The cache backend the environment chose, as the host's `CacheStore` layer. Each backend is
 * imported only when chosen: a host on `memory` never loads the Redis backend, and a project
 * that only ever uses one backend can drop the other package.
 *
 * @module
 */
import type { CacheStore } from "@neotamia/ntplatform-sdk/cache";
import type { Layer } from "effect";
import type { CacheEnv } from "./env";

export async function loadCacheStore(env: CacheEnv): Promise<Layer.Layer<CacheStore, unknown>> {
  if (env.backend === "redis") {
    const { redisCacheStore } = await import("@neotamia/ntplatform-cache-redis");
    return redisCacheStore({ url: env.url, keyPrefix: env.keyPrefix });
  }
  const { memoryCacheStore } = await import("@neotamia/ntplatform-cache-memory");
  return memoryCacheStore({ maxEntries: env.maxEntries, maxBytes: env.maxBytes });
}

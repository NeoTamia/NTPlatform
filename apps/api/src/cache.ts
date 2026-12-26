/**
 * The cache backend the environment chose, as the host's `CacheStore` layer. Each backend is
 * imported only when chosen: a host on `memory` never loads the Redis backend.
 *
 * Both packages stay dependencies of this playground host: `bun check` resolves every `import()`,
 * and `bun build` every one it inlines. A project that only ever uses one backend deletes the other
 * branch here, then the other package from its `package.json`.
 *
 * The build leaves the Redis backend out of `dist/index.js` (`--external`): the `import()` resolves
 * it from `node_modules` at startup, and the production image installs it only when its
 * `CACHE_BACKENDS` build argument lists `redis`. `bun tooling/modularity/bundle.ts` lists what the
 * bundle inlines.
 *
 * @module
 */
import type { CacheStore } from "@neotamia/ntplatform-sdk/cache";
import { Data, type Layer } from "effect";
import type { CacheEnv } from "./env";

/** Package of the Redis backend. */
export const REDIS_CACHE_PACKAGE = "@neotamia/ntplatform-cache-redis";

/**
 * `CACHE_BACKEND` chose a backend whose package is not installed: the production image ships
 * only the backends of its `CACHE_BACKENDS` build argument.
 */
export class CacheBackendNotInstalled extends Data.TaggedError("CacheBackendNotInstalled")<{
  readonly backend: "redis";
  readonly packageName: string;
}> {
  override get message(): string {
    return `CACHE_BACKEND=${this.backend} needs ${this.packageName}, which is not installed`;
  }
}

/** Whether `error` says that `specifier` itself cannot be resolved, not something it imports. */
const isNotInstalled = (error: unknown, specifier: string): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === "ERR_MODULE_NOT_FOUND" &&
  "specifier" in error &&
  error.specifier === specifier;

type RedisBackend = typeof import("@neotamia/ntplatform-cache-redis");

export interface LoadCacheStoreOptions {
  /** Imports the Redis backend. For tests: the default is the real `import()`. */
  readonly importRedis?: () => Promise<RedisBackend>;
  /** Called with a fixed event when Redis may evict the cache's keys on its own. */
  readonly warn?: (event: "cache.redis.eviction_unsafe") => void;
}

/**
 * @throws CacheBackendNotInstalled when the chosen backend's package is not installed.
 * @throws Error when `CACHE_KEY_PREFIX` is not a key prefix the Redis backend accepts.
 */
export async function loadCacheStore(
  env: CacheEnv,
  options: LoadCacheStoreOptions = {}
): Promise<Layer.Layer<CacheStore, unknown>> {
  if (env.backend === "redis") {
    const importRedis = options.importRedis ?? (() => import("@neotamia/ntplatform-cache-redis"));
    const { KEY_PREFIX_PATTERN, redisCacheStore } = await importRedis().catch((error: unknown) => {
      if (isNotInstalled(error, REDIS_CACHE_PACKAGE)) {
        throw new CacheBackendNotInstalled({ backend: "redis", packageName: REDIS_CACHE_PACKAGE });
      }
      throw error;
    });
    if (!KEY_PREFIX_PATTERN.test(env.keyPrefix)) {
      throw new Error("CACHE_KEY_PREFIX must be 1 to 64 letters, digits, '.', '_' or '-'");
    }
    const { warn } = options;
    return redisCacheStore({
      url: env.url,
      keyPrefix: env.keyPrefix,
      ...(warn ? { onUnsafeEviction: () => warn("cache.redis.eviction_unsafe") } : {}),
    });
  }
  const { memoryCacheStore } = await import("@neotamia/ntplatform-cache-memory");
  return memoryCacheStore({ maxEntries: env.maxEntries, maxBytes: env.maxBytes });
}

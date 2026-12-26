/**
 * The cache backend the environment chose, as the host's `CacheStore` layer. Each backend is
 * imported only when chosen: a host on `memory` never loads the Redis backend.
 *
 * Both packages stay dependencies of this playground host: `bun check` and `bun build` resolve
 * every `import()`. A project that only ever uses one backend deletes the other branch here, then
 * the other package from its `package.json`.
 *
 * `bun build` inlines both backends in `dist/index.js`. A module only imported dynamically is
 * wrapped in an `__esm` initializer that the `import()` runs: until then, only its hoisted
 * declarations and constant strings are evaluated, so nothing connects and nothing is computed.
 * `bun tooling/modularity/bundle.ts apps/api/src/index.ts` lists what the bundle inlines;
 * `--external` would instead leave the package to `node_modules` at runtime.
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
    return redisCacheStore({ url: env.url, keyPrefix: env.keyPrefix });
  }
  const { memoryCacheStore } = await import("@neotamia/ntplatform-cache-memory");
  return memoryCacheStore({ maxEntries: env.maxEntries, maxBytes: env.maxBytes });
}

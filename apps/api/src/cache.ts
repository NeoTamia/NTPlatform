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
import type { Layer } from "effect";
import type { CacheEnv } from "./env";

/** @throws Error when `CACHE_KEY_PREFIX` is not a key prefix the Redis backend accepts. */
export async function loadCacheStore(env: CacheEnv): Promise<Layer.Layer<CacheStore, unknown>> {
  if (env.backend === "redis") {
    const { KEY_PREFIX_PATTERN, redisCacheStore } = await import("@neotamia/ntplatform-cache-redis");
    if (!KEY_PREFIX_PATTERN.test(env.keyPrefix)) {
      throw new Error("CACHE_KEY_PREFIX must be 1 to 64 letters, digits, '.', '_' or '-'");
    }
    return redisCacheStore({ url: env.url, keyPrefix: env.keyPrefix });
  }
  const { memoryCacheStore } = await import("@neotamia/ntplatform-cache-memory");
  return memoryCacheStore({ maxEntries: env.maxEntries, maxBytes: env.maxBytes });
}

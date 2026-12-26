/**
 * Caching for plugins: the {@link Cache} service plugins require, and the {@link CacheStore} port
 * a backend implements. The SDK ships no backend: the host installs the one it chose
 * (`@neotamia/ntplatform-cache-memory`, `@neotamia/ntplatform-cache-redis`...) and gives plugins
 * `makeCache(store)` through its services.
 *
 * Values go through an Effect `Schema`: `set` encodes them to JSON, `get` decodes and checks them.
 * A backend that outlives the plugin (Redis) may hold values an older version wrote; a value that
 * no longer decodes is a miss instead of a wrong type. Every backend stores a copy: mutating a
 * value after `set`, or the one `get` returned, never changes the cache.
 *
 * A miss is not enough during a rolling deploy on a shared backend: both versions run at once, and
 * each one keeps overwriting what the other wrote. When a value's schema changes incompatibly,
 * change its keys too (`user:v2:42`, or a version in the prefix), so that both versions cache side
 * by side until the old one is gone.
 *
 * @module
 */
export {
  Cache,
  MAX_CACHE_KEY_LENGTH,
  MAX_CACHE_TAG_LENGTH,
  MAX_CACHE_TAGS,
  MAX_CACHE_TTL_MILLIS,
  MAX_CACHE_VALUE_BYTES,
  makeCache,
  type CacheSchema,
  type CacheSetOptions,
  type CacheShape,
} from "./cache";
export { CacheUnavailable, CacheValueInvalid, InvalidCacheArgument, type CacheOperation } from "./errors";
export { CacheStore, type CacheEntryOptions, type CacheStoreShape } from "./store";

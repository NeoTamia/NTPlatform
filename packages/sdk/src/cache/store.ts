/**
 * The port a cache backend implements. Plugins never see it: the host wraps it in the {@link Cache}
 * service, which picks the namespace from the calling plugin's identity.
 *
 * @module
 */
import { Context, type Effect, type Option } from "effect";
import type { CacheUnavailable } from "./errors";

/** How a backend stores one entry. `value` is the encoded value, an opaque string. */
export interface CacheEntryOptions {
  /** Milliseconds the entry lives, a positive integer. Without it, it lives until removed or evicted. */
  readonly ttlMillis?: number;
  /** The tags `deleteTag` finds the entry by, without duplicates. */
  readonly tags: readonly string[];
}

/**
 * A cache backend. Every operation takes the namespace it works in, a plugin id: entries of two
 * namespaces never mix, and no operation reaches outside its namespace. Arguments are already
 * validated: keys and tags are non-empty strings, and `ttlMillis` is a positive integer.
 *
 * Writing a key replaces its value, its TTL and its tags. Tags are exact: once the key no longer
 * carries a tag, `deleteTag` of that tag leaves it alone.
 */
export interface CacheStoreShape {
  readonly get: (namespace: string, key: string) => Effect.Effect<Option.Option<string>, CacheUnavailable>;
  readonly set: (
    namespace: string,
    key: string,
    value: string,
    options: CacheEntryOptions
  ) => Effect.Effect<void, CacheUnavailable>;
  /**
   * Removes the key, or only while it still holds `ifValue` when given. Whether it removed it.
   */
  readonly delete: (
    namespace: string,
    key: string,
    options?: { readonly ifValue?: string }
  ) => Effect.Effect<boolean, CacheUnavailable>;
  /** Removes every key that starts with `prefix` (every key for `""`), and says how many. */
  readonly deletePrefix: (namespace: string, prefix: string) => Effect.Effect<number, CacheUnavailable>;
  /** Removes every key tagged `tag`, and says how many. */
  readonly deleteTag: (namespace: string, tag: string) => Effect.Effect<number, CacheUnavailable>;
}

/** The cache backend the host chose. Implementations ship as their own packages. */
export class CacheStore extends Context.Service<CacheStore, CacheStoreShape>()("ntplatform/CacheStore") {}

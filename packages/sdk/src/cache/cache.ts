/**
 * The cache plugins use. Each call works in the namespace of the calling plugin, the one its
 * {@link Plugin} service names: a plugin cannot read, write or invalidate another plugin's entries
 * by mistake, whatever keys, prefixes or tags it picks.
 *
 * This guards against mistakes, not against a hostile plugin. Plugins run in the host's process,
 * and one that provides itself another identity (`Effect.provideService(effect, Plugin, { id:
 * "other", ... })`) works in that plugin's namespace. The host trusts the plugins it loads, as it
 * does for `PluginDatabase`, whose connection follows the same service.
 *
 * @module
 */
import { Context, Duration, Effect, Option, Schema } from "effect";
import { Plugin } from "../index";
import { CacheValueInvalid, InvalidCacheArgument, type CacheUnavailable } from "./errors";
import type { CacheStoreShape } from "./store";

/** Longest key or prefix, in UTF-16 code units. */
export const MAX_CACHE_KEY_LENGTH = 1024;
/** Longest tag, in UTF-16 code units. */
export const MAX_CACHE_TAG_LENGTH = 256;
/** Most tags one entry carries. */
export const MAX_CACHE_TAGS = 32;
/**
 * Longest TTL: 365 days. Without a TTL an entry lives until removed or evicted; a TTL is for
 * entries that go stale, and a longer one only risks overflowing a backend's clock.
 */
export const MAX_CACHE_TTL_MILLIS = 365 * 24 * 60 * 60 * 1000;
/** Largest encoded value, in UTF-8 bytes of its JSON: 1 MiB. A cache holds many small values. */
export const MAX_CACHE_VALUE_BYTES = 1024 * 1024;

/**
 * A schema whose values can be cached: it needs no services, and `Schema.toCodecJson` derives its
 * JSON form (dates, bigints, `Option`, classes and the like included).
 */
export type CacheSchema<A> = Schema.Codec<A, unknown, never, never>;

export interface CacheSetOptions {
  /**
   * How long the entry lives. Without it, or with an infinite duration, it lives until it is
   * deleted, invalidated or evicted by the backend.
   */
  readonly ttl?: Duration.Input;
  /** Labels to invalidate the entry by, along with others: `invalidateTag("user:42")`. */
  readonly tags?: readonly string[];
}

export interface CacheShape {
  /**
   * The value cached at `key`, decoded with `schema`. A value that no longer decodes (written by an
   * older version of the plugin, with another shape) is a miss, and is removed.
   */
  readonly get: <A>(
    key: string,
    schema: CacheSchema<A>
  ) => Effect.Effect<Option.Option<A>, CacheUnavailable | InvalidCacheArgument, Plugin>;
  /** Caches `value` at `key`, encoded with `schema`, replacing the value, TTL and tags it had. */
  readonly set: <A>(
    key: string,
    schema: CacheSchema<A>,
    value: A,
    options?: CacheSetOptions
  ) => Effect.Effect<void, CacheUnavailable | InvalidCacheArgument | CacheValueInvalid, Plugin>;
  /** Removes `key`. Whether it was cached. */
  readonly delete: (key: string) => Effect.Effect<boolean, CacheUnavailable | InvalidCacheArgument, Plugin>;
  /** Removes every key of the plugin that starts with `prefix`, every key for `""`. How many. */
  readonly invalidatePrefix: (prefix: string) => Effect.Effect<number, CacheUnavailable | InvalidCacheArgument, Plugin>;
  /** Removes every key of the plugin tagged `tag`. How many. */
  readonly invalidateTag: (tag: string) => Effect.Effect<number, CacheUnavailable | InvalidCacheArgument, Plugin>;
}

/**
 * Host service that gives plugins their cache. Plugins list it in `requires`; the host builds it
 * from the backend it chose with {@link makeCache}.
 *
 * @example
 * ```ts
 * const User = Schema.Struct({ id: Schema.String, name: Schema.String });
 *
 * export default definePlugin({
 *   id: "users",
 *   name: "Users",
 *   requires: [Cache],
 *   enable: Effect.gen(function* () {
 *     const cache = yield* Cache;
 *     yield* cache.set("user:42", User, { id: "42", name: "Ada" }, { ttl: "5 minutes", tags: ["users"] });
 *     const user = yield* cache.get("user:42", User); // Option<User>
 *     yield* cache.invalidateTag("users");
 *   }),
 * });
 * ```
 */
export class Cache extends Context.Service<Cache, CacheShape>()("ntplatform/Cache") {}

const invalid = (argument: InvalidCacheArgument["argument"], reason: string) =>
  Effect.fail(new InvalidCacheArgument({ argument, reason }));

function checkKey(argument: "key" | "prefix", key: string): Effect.Effect<void, InvalidCacheArgument> {
  if (typeof key !== "string") return invalid(argument, "must be a string");
  if (argument === "key" && key.length === 0) return invalid(argument, "must not be empty");
  if (key.length > MAX_CACHE_KEY_LENGTH) return invalid(argument, `must be at most ${MAX_CACHE_KEY_LENGTH} characters`);
  // A lone surrogate has no UTF-8 form: backends would store a replacement character instead.
  if (!key.isWellFormed()) return invalid(argument, "must be well-formed Unicode");
  return Effect.void;
}

function checkTag(tag: string): Effect.Effect<void, InvalidCacheArgument> {
  if (typeof tag !== "string" || tag.length === 0) return invalid("tag", "must be a non-empty string");
  if (tag.length > MAX_CACHE_TAG_LENGTH) return invalid("tag", `must be at most ${MAX_CACHE_TAG_LENGTH} characters`);
  if (!tag.isWellFormed()) return invalid("tag", "must be well-formed Unicode");
  return Effect.void;
}

/** Milliseconds of a TTL, rounded up, or `undefined` for none. */
function ttlMillis(ttl: Duration.Input | undefined): Effect.Effect<number | undefined, InvalidCacheArgument> {
  if (ttl === undefined) return Effect.succeed(undefined);
  const duration = Duration.fromInput(ttl);
  if (Option.isNone(duration)) return invalid("ttl", "is not a duration");
  if (!Duration.isFinite(duration.value)) return Effect.succeed(undefined);
  const millis = Math.ceil(Duration.toMillis(duration.value));
  if (!(millis > 0)) return invalid("ttl", "must be positive");
  if (millis > MAX_CACHE_TTL_MILLIS) return invalid("ttl", `must be at most ${MAX_CACHE_TTL_MILLIS} ms (365 days)`);
  return Effect.succeed(millis);
}

/** A JSON codec per schema, built once: deriving it walks the schema. */
const codecs = new WeakMap<object, Schema.Codec<unknown, string>>();
function codecOf<A>(schema: CacheSchema<A>): Schema.Codec<A, string> {
  let codec = codecs.get(schema);
  if (!codec) {
    codec = Schema.fromJsonString(Schema.toCodecJson(schema));
    codecs.set(schema, codec);
  }
  // Keyed by `schema` itself, so the codec decodes to its `A`.
  return codec as Schema.Codec<A, string>;
}

/** The {@link Cache} service over a backend. */
export function makeCache(store: CacheStoreShape): CacheShape {
  return {
    get: (key, schema) =>
      Effect.gen(function* () {
        yield* checkKey("key", key);
        const { id } = yield* Plugin;
        const cached = yield* store.get(id, key);
        if (Option.isNone(cached)) return Option.none();
        const decoded = yield* Effect.option(Schema.decodeEffect(codecOf(schema))(cached.value));
        // A stale shape is dropped, but only while it is still the value read: during a rolling
        // deploy on a shared backend, the other version may have written its own since. The next
        // `set` would overwrite it anyway, so a failed delete changes nothing the caller needs.
        if (Option.isNone(decoded)) yield* Effect.ignore(store.delete(id, key, { ifValue: cached.value }));
        return decoded;
      }),
    set: (key, schema, value, options = {}) =>
      Effect.gen(function* () {
        yield* checkKey("key", key);
        // Untyped code may pass a string: spread, `"users"` would be the tags u, s, e and r.
        if (options.tags !== undefined && !Array.isArray(options.tags))
          return yield* invalid("tag", "tags must be an array");
        const tags = [...new Set(options.tags ?? [])];
        if (tags.length > MAX_CACHE_TAGS) return yield* invalid("tag", `at most ${MAX_CACHE_TAGS} tags per entry`);
        yield* Effect.forEach(tags, checkTag, { discard: true });
        const ttl = yield* ttlMillis(options.ttl);
        const encoded = yield* Schema.encodeEffect(codecOf(schema))(value).pipe(
          Effect.mapError(cause => new CacheValueInvalid({ cause }))
        );
        // A UTF-16 unit takes at most 3 bytes: only a long string needs counting.
        if (encoded.length * 3 > MAX_CACHE_VALUE_BYTES && Buffer.byteLength(encoded) > MAX_CACHE_VALUE_BYTES) {
          return yield* invalid("value", `must encode to at most ${MAX_CACHE_VALUE_BYTES} bytes of JSON`);
        }
        const { id } = yield* Plugin;
        yield* store.set(id, key, encoded, ttl === undefined ? { tags } : { ttlMillis: ttl, tags });
      }),
    delete: key =>
      Effect.gen(function* () {
        yield* checkKey("key", key);
        const { id } = yield* Plugin;
        return yield* store.delete(id, key);
      }),
    invalidatePrefix: prefix =>
      Effect.gen(function* () {
        yield* checkKey("prefix", prefix);
        const { id } = yield* Plugin;
        return yield* store.deletePrefix(id, prefix);
      }),
    invalidateTag: tag =>
      Effect.gen(function* () {
        yield* checkTag(tag);
        const { id } = yield* Plugin;
        return yield* store.deleteTag(id, tag);
      }),
  };
}

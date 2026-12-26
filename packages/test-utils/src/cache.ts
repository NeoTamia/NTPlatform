/**
 * The contract every cache backend meets, as a `bun:test` suite. A backend's tests call
 * {@link cacheStoreContract} with a way to open the store: the suite drives it through the SDK's
 * `Cache` service, as plugins do, so it covers the service and the backend together.
 *
 * Each test works in namespaces of its own (random plugin ids): a backend shared between tests,
 * such as one Redis database, needs no cleanup between them.
 *
 * @module
 */
import { describe, expect, test } from "bun:test";
import { Plugin } from "@neotamia/ntplatform-sdk";
import {
  CacheValueInvalid,
  InvalidCacheArgument,
  MAX_CACHE_KEY_LENGTH,
  MAX_CACHE_TTL_MILLIS,
  makeCache,
  type CacheShape,
  type CacheStoreShape,
} from "@neotamia/ntplatform-sdk/cache";
import { Effect, Option, Schema, type Scope } from "effect";

export interface CacheStoreContractOptions {
  /** Opens the store under test. Its scope closes when the test ends. */
  readonly open: Effect.Effect<CacheStoreShape, unknown, Scope.Scope>;
  /** Milliseconds a short TTL lasts; tests wait twice as long for it to pass. Defaults to 60. */
  readonly shortTtlMillis?: number;
}

const silent = { info: () => {}, warn: () => {}, error: () => {} };

/** A namespace no other test uses. */
const freshPlugin = () => `contract-${crypto.randomUUID().slice(0, 8)}`;

/** Runs an effect as the plugin `id`. */
const as =
  (id: string) =>
  <A, E>(effect: Effect.Effect<A, E, Plugin>) =>
    Effect.provideService(effect, Plugin, { id, log: silent });

const User = Schema.Struct({ id: Schema.String, name: Schema.String, joined: Schema.Date });
const user = { id: "42", name: "Ada", joined: new Date("2026-01-02T03:04:05.000Z") };

type Body = (context: {
  readonly cache: CacheShape;
  readonly store: CacheStoreShape;
}) => Effect.Effect<void, unknown, Scope.Scope>;

export function cacheStoreContract(name: string, options: CacheStoreContractOptions): void {
  const shortTtl = options.shortTtlMillis ?? 60;
  const run = (body: Body) => () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* options.open;
          yield* body({ cache: makeCache(store), store });
        })
      )
    );

  describe(`${name} cache store contract`, () => {
    test(
      "misses a key never set",
      run(({ cache }) =>
        Effect.gen(function* () {
          expect(yield* as(freshPlugin())(cache.get("missing", User))).toEqual(Option.none());
        })
      )
    );

    test(
      "returns what was set, decoded with its schema",
      run(({ cache }) =>
        Effect.gen(function* () {
          const plugin = as(freshPlugin());
          yield* plugin(cache.set("user:42", User, user));
          const cached = yield* plugin(cache.get("user:42", User));
          expect(cached).toEqual(Option.some(user));
          expect(Option.getOrThrow(cached).joined).toBeInstanceOf(Date);
        })
      )
    );

    test(
      "stores a copy: mutating a value read leaves the cache as it was",
      run(({ cache }) =>
        Effect.gen(function* () {
          const plugin = as(freshPlugin());
          const Tags = Schema.mutable(Schema.Array(Schema.String));
          const tags = ["a"];
          yield* plugin(cache.set("tags", Tags, tags));
          tags.push("after-set");
          Option.getOrThrow(yield* plugin(cache.get("tags", Tags))).push("after-get");
          expect(yield* plugin(cache.get("tags", Tags))).toEqual(Option.some(["a"]));
        })
      )
    );

    test(
      "replaces the value of a key set again",
      run(({ cache }) =>
        Effect.gen(function* () {
          const plugin = as(freshPlugin());
          yield* plugin(cache.set("count", Schema.Number, 1));
          yield* plugin(cache.set("count", Schema.Number, 2));
          expect(yield* plugin(cache.get("count", Schema.Number))).toEqual(Option.some(2));
        })
      )
    );

    test(
      "expires an entry after its TTL, and keeps one without",
      run(({ cache }) =>
        Effect.gen(function* () {
          const plugin = as(freshPlugin());
          yield* plugin(cache.set("short", Schema.String, "gone", { ttl: shortTtl }));
          yield* plugin(cache.set("long", Schema.String, "kept", { ttl: "1 hour" }));
          yield* plugin(cache.set("forever", Schema.String, "kept"));
          expect(yield* plugin(cache.get("short", Schema.String))).toEqual(Option.some("gone"));
          yield* Effect.sleep(shortTtl * 2);
          expect(yield* plugin(cache.get("short", Schema.String))).toEqual(Option.none());
          expect(yield* plugin(cache.get("long", Schema.String))).toEqual(Option.some("kept"));
          expect(yield* plugin(cache.get("forever", Schema.String))).toEqual(Option.some("kept"));
        })
      )
    );

    test(
      "a value set again without a TTL loses the previous one",
      run(({ cache }) =>
        Effect.gen(function* () {
          const plugin = as(freshPlugin());
          yield* plugin(cache.set("key", Schema.String, "first", { ttl: shortTtl }));
          yield* plugin(cache.set("key", Schema.String, "second"));
          yield* Effect.sleep(shortTtl * 2);
          expect(yield* plugin(cache.get("key", Schema.String))).toEqual(Option.some("second"));
        })
      )
    );

    test(
      "deletes a key, and says whether it was there",
      run(({ cache }) =>
        Effect.gen(function* () {
          const plugin = as(freshPlugin());
          yield* plugin(cache.set("key", Schema.String, "value"));
          expect(yield* plugin(cache.delete("key"))).toBe(true);
          expect(yield* plugin(cache.delete("key"))).toBe(false);
          expect(yield* plugin(cache.get("key", Schema.String))).toEqual(Option.none());
        })
      )
    );

    test(
      "invalidates the keys that start with a prefix, taken literally",
      run(({ cache }) =>
        Effect.gen(function* () {
          const plugin = as(freshPlugin());
          for (const key of ["user:1", "user:2", "user*:3", "users", "post:1", "[user]:4"]) {
            yield* plugin(cache.set(key, Schema.String, key));
          }
          expect(yield* plugin(cache.invalidatePrefix("user:"))).toBe(2);
          expect(yield* plugin(cache.invalidatePrefix("user*"))).toBe(1);
          expect(yield* plugin(cache.invalidatePrefix("[user]"))).toBe(1);
          expect(yield* plugin(cache.get("users", Schema.String))).toEqual(Option.some("users"));
          expect(yield* plugin(cache.get("post:1", Schema.String))).toEqual(Option.some("post:1"));
          expect(yield* plugin(cache.get("user:1", Schema.String))).toEqual(Option.none());
          expect(yield* plugin(cache.invalidatePrefix(""))).toBe(2);
          expect(yield* plugin(cache.get("users", Schema.String))).toEqual(Option.none());
        })
      )
    );

    test(
      "invalidates every key of a tag, and only the tags a key carries now",
      run(({ cache }) =>
        Effect.gen(function* () {
          const plugin = as(freshPlugin());
          yield* plugin(cache.set("a", Schema.String, "a", { tags: ["users", "team:1"] }));
          yield* plugin(cache.set("b", Schema.String, "b", { tags: ["users"] }));
          yield* plugin(cache.set("c", Schema.String, "c", { tags: ["posts"] }));
          // `b` no longer carries `users`: invalidating it must leave `b` alone.
          yield* plugin(cache.set("b", Schema.String, "b2", { tags: ["posts"] }));
          expect(yield* plugin(cache.invalidateTag("users"))).toBe(1);
          expect(yield* plugin(cache.get("a", Schema.String))).toEqual(Option.none());
          expect(yield* plugin(cache.get("b", Schema.String))).toEqual(Option.some("b2"));
          expect(yield* plugin(cache.invalidateTag("team:1"))).toBe(0);
          expect(yield* plugin(cache.invalidateTag("posts"))).toBe(2);
          expect(yield* plugin(cache.get("c", Schema.String))).toEqual(Option.none());
          expect(yield* plugin(cache.invalidateTag("unknown"))).toBe(0);
        })
      )
    );

    test(
      "a tag outlives a short-lived entry while a longer-lived one carries it",
      run(({ cache }) =>
        Effect.gen(function* () {
          const plugin = as(freshPlugin());
          yield* plugin(cache.set("short", Schema.String, "a", { ttl: shortTtl, tags: ["t"] }));
          yield* plugin(cache.set("long", Schema.String, "b", { ttl: "1 hour", tags: ["t"] }));
          // In the other order too: an entry without TTL keeps the tag of a short-lived one.
          yield* plugin(cache.set("brief", Schema.String, "d", { ttl: shortTtl, tags: ["u"] }));
          yield* plugin(cache.set("forever", Schema.String, "c", { tags: ["u"] }));
          yield* Effect.sleep(shortTtl * 4);
          expect(yield* plugin(cache.invalidateTag("t"))).toBe(1);
          expect(yield* plugin(cache.get("long", Schema.String))).toEqual(Option.none());
          expect(yield* plugin(cache.invalidateTag("u"))).toBe(1);
          expect(yield* plugin(cache.get("forever", Schema.String))).toEqual(Option.none());
        })
      )
    );

    test(
      "a deleted key leaves its tags",
      run(({ cache }) =>
        Effect.gen(function* () {
          const plugin = as(freshPlugin());
          yield* plugin(cache.set("a", Schema.String, "a", { tags: ["users"] }));
          yield* plugin(cache.delete("a"));
          yield* plugin(cache.set("a", Schema.String, "untagged"));
          expect(yield* plugin(cache.invalidateTag("users"))).toBe(0);
          expect(yield* plugin(cache.get("a", Schema.String))).toEqual(Option.some("untagged"));
        })
      )
    );

    test(
      "an expired key set again leaves the tags it had",
      run(({ cache }) =>
        Effect.gen(function* () {
          const plugin = as(freshPlugin());
          yield* plugin(cache.set("a", Schema.String, "a", { ttl: shortTtl, tags: ["users"] }));
          yield* plugin(cache.set("b", Schema.String, "b", { tags: ["users"] }));
          yield* Effect.sleep(shortTtl * 2);
          yield* plugin(cache.set("a", Schema.String, "untagged"));
          expect(yield* plugin(cache.invalidateTag("users"))).toBe(1);
          expect(yield* plugin(cache.get("a", Schema.String))).toEqual(Option.some("untagged"));
        })
      )
    );

    test(
      "keeps each plugin in its own namespace",
      run(({ cache }) =>
        Effect.gen(function* () {
          const first = as(freshPlugin());
          const second = as(freshPlugin());
          yield* first(cache.set("shared", Schema.String, "first", { tags: ["shared"] }));
          expect(yield* second(cache.get("shared", Schema.String))).toEqual(Option.none());
          expect(yield* second(cache.delete("shared"))).toBe(false);
          expect(yield* second(cache.invalidatePrefix(""))).toBe(0);
          expect(yield* second(cache.invalidateTag("shared"))).toBe(0);
          yield* second(cache.set("shared", Schema.String, "second", { tags: ["shared"] }));
          expect(yield* first(cache.get("shared", Schema.String))).toEqual(Option.some("first"));
          expect(yield* second(cache.get("shared", Schema.String))).toEqual(Option.some("second"));
          expect(yield* second(cache.invalidateTag("shared"))).toBe(1);
          expect(yield* first(cache.get("shared", Schema.String))).toEqual(Option.some("first"));
        })
      )
    );

    test(
      "a namespace that holds another as a prefix stays apart",
      run(({ cache }) =>
        Effect.gen(function* () {
          const base = freshPlugin();
          yield* as(base)(cache.set("key", Schema.String, "base"));
          yield* as(`${base}-more`)(cache.set("key", Schema.String, "more"));
          expect(yield* as(`${base}-more`)(cache.invalidatePrefix(""))).toBe(1);
          expect(yield* as(base)(cache.get("key", Schema.String))).toEqual(Option.some("base"));
        })
      )
    );

    test(
      "deletes a key only while it holds the value given",
      run(({ cache, store }) =>
        Effect.gen(function* () {
          const id = freshPlugin();
          yield* as(id)(cache.set("key", Schema.String, "mine"));
          expect(yield* store.delete(id, "key", { ifValue: '"theirs"' })).toBe(false);
          expect(yield* as(id)(cache.get("key", Schema.String))).toEqual(Option.some("mine"));
          expect(yield* store.delete(id, "key", { ifValue: '"mine"' })).toBe(true);
          expect(yield* store.get(id, "key")).toEqual(Option.none());
        })
      )
    );

    test(
      "a value that no longer decodes is a miss, and is removed",
      run(({ cache, store }) =>
        Effect.gen(function* () {
          const id = freshPlugin();
          yield* as(id)(cache.set("user", Schema.String, "not a user"));
          expect(yield* as(id)(cache.get("user", User))).toEqual(Option.none());
          expect(yield* store.get(id, "user")).toEqual(Option.none());
        })
      )
    );

    test(
      "refuses invalid arguments and values that do not encode",
      run(({ cache }) =>
        Effect.gen(function* () {
          const plugin = as(freshPlugin());
          const refusal = <A, E>(effect: Effect.Effect<A, E, Plugin>) => Effect.flip(plugin(effect));
          expect(yield* refusal(cache.get("", Schema.String))).toBeInstanceOf(InvalidCacheArgument);
          expect(yield* refusal(cache.get("k".repeat(MAX_CACHE_KEY_LENGTH + 1), Schema.String))).toMatchObject({
            argument: "key",
          });
          expect(yield* refusal(cache.set("k", Schema.String, "v", { ttl: 0 }))).toMatchObject({ argument: "ttl" });
          // Past MAX_CACHE_TTL_MILLIS: a backend's clock could overflow.
          expect(yield* refusal(cache.set("k", Schema.String, "v", { ttl: "100000000000 days" }))).toMatchObject({
            argument: "ttl",
          });
          yield* plugin(cache.set("k", Schema.String, "v", { ttl: MAX_CACHE_TTL_MILLIS }));
          yield* plugin(cache.delete("k"));
          expect(yield* refusal(cache.set("k", Schema.String, "v", { tags: [""] }))).toMatchObject({ argument: "tag" });
          expect(yield* refusal(cache.invalidateTag(""))).toMatchObject({ argument: "tag" });
          // A value of the wrong type, as untyped code could pass it.
          const wrong: unknown = 42;
          expect(yield* refusal(cache.set("k", Schema.String, wrong as string))).toBeInstanceOf(CacheValueInvalid);
          expect(yield* plugin(cache.get("k", Schema.String))).toEqual(Option.none());
        })
      )
    );
  });
}

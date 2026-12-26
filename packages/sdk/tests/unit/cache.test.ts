import { describe, expect, test } from "bun:test";
import { Effect, Option, Schema } from "effect";
import { Plugin } from "@/index";
import { CacheUnavailable, MAX_CACHE_TAGS, MAX_CACHE_VALUE_BYTES, makeCache, type CacheStoreShape } from "@/cache";

/** A store that records what the service asks of it and holds nothing. */
function recordingStore() {
  const calls: unknown[][] = [];
  const store: CacheStoreShape = {
    get: (...args) => Effect.sync(() => (calls.push(["get", ...args]), Option.none())),
    set: (...args) => Effect.sync(() => void calls.push(["set", ...args])),
    delete: (...args) => Effect.sync(() => (calls.push(["delete", ...args]), false)),
    deletePrefix: (...args) => Effect.sync(() => (calls.push(["deletePrefix", ...args]), 0)),
    deleteTag: (...args) => Effect.sync(() => (calls.push(["deleteTag", ...args]), 0)),
  };
  return { calls, store };
}

const asPlugin = <A, E>(effect: Effect.Effect<A, E, Plugin>) =>
  Effect.runPromise(Effect.provideService(effect, Plugin, { id: "notes", log: { info() {}, warn() {}, error() {} } }));

describe("cache service", () => {
  test("works in the calling plugin's namespace", async () => {
    const { calls, store } = recordingStore();
    const cache = makeCache(store);
    await asPlugin(cache.get("k", Schema.String));
    await asPlugin(cache.delete("k"));
    await asPlugin(cache.invalidatePrefix("p"));
    await asPlugin(cache.invalidateTag("t"));
    expect(calls).toEqual([
      ["get", "notes", "k"],
      ["delete", "notes", "k"],
      ["deletePrefix", "notes", "p"],
      ["deleteTag", "notes", "t"],
    ]);
  });

  test("hands the backend the JSON value, the TTL in whole milliseconds and each tag once", async () => {
    const { calls, store } = recordingStore();
    const cache = makeCache(store);
    const At = Schema.Struct({ at: Schema.Date });
    await asPlugin(cache.set("k", At, { at: new Date(0) }, { ttl: "1500 micros", tags: ["a", "b", "a"] }));
    await asPlugin(cache.set("k", Schema.String, "v", { ttl: "Infinity" }));
    await asPlugin(cache.set("k", Schema.String, "v"));
    expect(calls).toEqual([
      ["set", "notes", "k", '{"at":"1970-01-01T00:00:00.000Z"}', { ttlMillis: 2, tags: ["a", "b"] }],
      ["set", "notes", "k", '"v"', { tags: [] }],
      ["set", "notes", "k", '"v"', { tags: [] }],
    ]);
  });

  test("refuses too many tags, and a TTL that is not a duration, before reaching the backend", async () => {
    const { calls, store } = recordingStore();
    const cache = makeCache(store);
    const tags = Array.from({ length: MAX_CACHE_TAGS + 1 }, (_, index) => `t${index}`);
    expect(await asPlugin(Effect.flip(cache.set("k", Schema.String, "v", { tags })))).toMatchObject({
      argument: "tag",
    });
    // Untyped code may pass anything.
    const ttl: unknown = "soon";
    expect(await asPlugin(Effect.flip(cache.set("k", Schema.String, "v", { ttl: ttl as "1 second" })))).toMatchObject({
      argument: "ttl",
    });
    expect(calls).toEqual([]);
  });

  test("refuses a value larger than MAX_CACHE_VALUE_BYTES of JSON, counted in UTF-8 bytes", async () => {
    const { calls, store } = recordingStore();
    const cache = makeCache(store);
    // Mostly 3-byte characters, padded so that its JSON (2 quotes added) is exactly the limit.
    const euros = "€".repeat(Math.floor((MAX_CACHE_VALUE_BYTES - 2) / 3));
    const exact = euros + "a".repeat(MAX_CACHE_VALUE_BYTES - 2 - Buffer.byteLength(euros));
    await asPlugin(cache.set("fits", Schema.String, exact));
    expect(await asPlugin(Effect.flip(cache.set("big", Schema.String, `${exact}a`)))).toMatchObject({
      argument: "value",
    });
    expect(calls.map(([operation, , key]) => `${operation} ${key}`)).toEqual(["set fits"]);
  });

  test("removes a value that no longer decodes only while it is still the one read", async () => {
    const { calls, store } = recordingStore();
    const stale = { ...store, get: () => Effect.succeed(Option.some('"written by an older version"')) };
    const cache = makeCache(stale);
    expect(await asPlugin(cache.get("k", Schema.Number))).toEqual(Option.none());
    expect(calls).toEqual([["delete", "notes", "k", { ifValue: '"written by an older version"' }]]);
  });

  test("refuses tags that are not an array, and keys, prefixes or tags with a lone surrogate", async () => {
    const { calls, store } = recordingStore();
    const cache = makeCache(store);
    const tags: unknown = "users";
    const refusal = <A, E>(effect: Effect.Effect<A, E, Plugin>) => asPlugin(Effect.flip(effect));
    expect(await refusal(cache.set("k", Schema.String, "v", { tags: tags as string[] }))).toMatchObject({
      argument: "tag",
      reason: "tags must be an array",
    });
    const lone = "user:\uD800";
    expect(await refusal(cache.get(lone, Schema.String))).toMatchObject({ argument: "key" });
    expect(await refusal(cache.invalidatePrefix(lone))).toMatchObject({ argument: "prefix" });
    expect(await refusal(cache.set("k", Schema.String, "v", { tags: [lone] }))).toMatchObject({ argument: "tag" });
    expect(await refusal(cache.invalidateTag(lone))).toMatchObject({ argument: "tag" });
    // Astral characters are well formed: a surrogate pair is one character.
    await asPlugin(cache.set("user:😀", Schema.String, "v", { tags: ["😀"] }));
    expect(calls.map(([operation]) => operation)).toEqual(["set"]);
  });

  test("passes a backend failure on", async () => {
    const { store } = recordingStore();
    const failing = { ...store, get: () => Effect.fail(new CacheUnavailable({ operation: "get" })) };
    const error = await asPlugin(Effect.flip(makeCache(failing).get("k", Schema.String)));
    expect(error).toBeInstanceOf(CacheUnavailable);
  });
});

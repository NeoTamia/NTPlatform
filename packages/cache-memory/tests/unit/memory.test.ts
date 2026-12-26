import { describe, expect, test } from "bun:test";
import { cacheStoreContract } from "@neotamia/ntplatform-test-utils/cache";
import { Effect, Option } from "effect";
import { makeMemoryCacheStore } from "../../src";

cacheStoreContract("memory", { open: Effect.sync(() => makeMemoryCacheStore()) });

const entry = { tags: [] };

describe("memory cache store", () => {
  test("past maxEntries, evicts the least recently used entry of the biggest namespace", async () => {
    const store = makeMemoryCacheStore({ maxEntries: 4, maxEntriesPerNamespace: 4 });
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* store.set("small", "old", "0", entry);
        yield* store.set("big", "first", "1", entry);
        yield* store.set("big", "second", "2", entry);
        yield* store.set("big", "third", "3", entry);
        // Reading `first` makes `second` the least recently used one of `big`.
        yield* store.get("big", "first");
        yield* store.set("small", "new", "3", entry);
        expect(yield* store.get("big", "second")).toEqual(Option.none());
        expect(yield* store.get("big", "first")).toEqual(Option.some("1"));
        // The oldest entry of all, but in the smaller namespace: it stays.
        expect(yield* store.get("small", "old")).toEqual(Option.some("0"));
      })
    );
  });

  test("on a tie, the namespace that writes pays", async () => {
    const store = makeMemoryCacheStore({ maxEntries: 5, maxEntriesPerNamespace: 5 });
    await Effect.runPromise(
      Effect.gen(function* () {
        for (const key of ["a1", "a2"]) yield* store.set("a", key, key, entry);
        for (const key of ["b1", "b2", "b3"]) yield* store.set("b", key, key, entry);
        // Six entries, three in each namespace: `a` writes, `a` pays.
        yield* store.set("a", "a3", "a3", entry);
        expect(yield* store.get("a", "a1")).toEqual(Option.none());
        expect(yield* store.get("b", "b1")).toEqual(Option.some("b1"));
      })
    );
  });

  test("over the byte bound, the namespace holding the most bytes pays, not the most entries", async () => {
    const store = makeMemoryCacheStore({ maxBytes: 30, maxBytesPerNamespace: 20 });
    await Effect.runPromise(
      Effect.gen(function* () {
        // 18 bytes in one entry, against 5-byte entries.
        yield* store.set("large", "big", "x".repeat(15), entry);
        for (const key of ["s1", "s2", "s3"]) yield* store.set("small", key, "abc", entry);
        expect(yield* store.get("large", "big")).toEqual(Option.none());
        for (const key of ["s1", "s2", "s3"]) expect(yield* store.get("small", key)).toEqual(Option.some("abc"));
      })
    );
  });

  test("however many plugins write, one that holds little keeps its entries", async () => {
    const store = makeMemoryCacheStore({ maxEntries: 10 });
    await Effect.runPromise(
      Effect.gen(function* () {
        for (const key of ["a1", "a2", "a3"]) yield* store.set("a", key, key, entry);
        for (let index = 0; index < 500; index++) yield* store.set("b", `k${index}`, "v", entry);
        for (let index = 0; index < 500; index++) yield* store.set("c", `k${index}`, "v", entry);
        for (const key of ["a1", "a2", "a3"]) expect(yield* store.get("a", key)).toEqual(Option.some(key));
        expect((yield* store.deletePrefix("b", "")) + (yield* store.deletePrefix("c", ""))).toBe(7);
      })
    );
  });

  test("drops expired entries before evicting a live one", async () => {
    const store = makeMemoryCacheStore({ maxEntries: 3, maxEntriesPerNamespace: 3 });
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* store.set("b", "short", "1", { ttlMillis: 1, tags: [] });
        yield* store.set("a", "old", "2", entry);
        yield* store.set("a", "other", "3", entry);
        // `short` is now the most recently used entry, and expires.
        yield* store.get("b", "short");
        yield* Effect.sleep(5);
        yield* store.set("a", "new", "4", entry);
        expect(yield* store.get("a", "old")).toEqual(Option.some("2"));
      })
    );
  });

  test("an evicted entry leaves its tags", async () => {
    const store = makeMemoryCacheStore({ maxEntries: 1, maxEntriesPerNamespace: 1 });
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* store.set("a", "tagged", "1", { tags: ["t"] });
        yield* store.set("a", "other", "2", entry);
        yield* store.set("a", "tagged", "3", entry);
        expect(yield* store.deleteTag("a", "t")).toBe(0);
        expect(yield* store.get("a", "tagged")).toEqual(Option.some("3"));
      })
    );
  });

  test("an expired entry counts in no invalidation", async () => {
    const store = makeMemoryCacheStore();
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* store.set("a", "key", "1", { ttlMillis: 1, tags: ["t"] });
        yield* store.set("a", "kept", "2", { tags: ["t"] });
        yield* Effect.sleep(5);
        expect(yield* store.deleteTag("a", "t")).toBe(1);
        yield* store.set("a", "key", "1", { ttlMillis: 1, tags: [] });
        yield* Effect.sleep(5);
        expect(yield* store.deletePrefix("a", "")).toBe(0);
        expect(yield* store.delete("a", "key")).toBe(false);
      })
    );
  });

  test("a plugin that writes past its quota evicts its own entries, never the others'", async () => {
    const store = makeMemoryCacheStore({ maxEntries: 10 });
    await Effect.runPromise(
      Effect.gen(function* () {
        for (const key of ["a", "b", "c"]) yield* store.set("quiet", key, key, entry);
        for (let index = 0; index < 100; index++) yield* store.set("noisy", `k${index}`, "v", entry);
        for (const key of ["a", "b", "c"]) expect(yield* store.get("quiet", key)).toEqual(Option.some(key));
        // Half of the cache by default: its 5 most recent entries.
        expect(yield* store.deletePrefix("noisy", "")).toBe(5);
      })
    );
  });

  test("holds at most maxBytes of keys, values and tags, evicting from the biggest namespace", async () => {
    // Each entry: 2 bytes of key, 8 of value, 0 of tags. Two namespaces of 20 bytes, 30 in all.
    const store = makeMemoryCacheStore({ maxBytes: 30, maxBytesPerNamespace: 20 });
    const held = (name: string, key: string) => Effect.map(store.get(name, key), Option.isSome);
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* store.set("a", "k1", "12345678", entry);
        yield* store.set("a", "k2", "12345678", entry);
        yield* store.set("b", "k3", "12345678", entry);
        // 40 bytes, 20 in each namespace: the writer pays.
        yield* store.set("b", "k4", "12345678", entry);
        expect([
          yield* held("b", "k3"),
          yield* held("a", "k1"),
          yield* held("a", "k2"),
          yield* held("b", "k4"),
        ]).toEqual([false, true, true, true]);
        // Bytes in UTF-8, tags included: 2 of key, 7 of value ("€" is 3), 2 of tag, 11 in all. With
        // k4, `b` holds 21 of its 20: k4 goes. The cache holds 31 of its 30: `a`, the biggest, loses
        // its least recently used entry, k1.
        yield* store.set("b", "k5", "€€a", { tags: ["tt"] });
        expect([
          yield* held("b", "k4"),
          yield* held("a", "k1"),
          yield* held("a", "k2"),
          yield* held("b", "k5"),
        ]).toEqual([false, false, true, true]);
      })
    );
  });

  test("a namespace's byte budget evicts its own entries first, and refuses an entry larger than it", async () => {
    const store = makeMemoryCacheStore({ maxBytes: 100, maxBytesPerNamespace: 20 });
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* store.set("quiet", "k", "12345678", entry);
        // 11 bytes each: two exceed the namespace's 20.
        yield* store.set("noisy", "k1", "123456789", entry);
        yield* store.set("noisy", "k2", "123456789", entry);
        expect(yield* store.get("noisy", "k1")).toEqual(Option.none());
        yield* store.set("noisy", "small", "1", entry);
        yield* store.set("noisy", "k2", "x".repeat(19), entry);
        expect(yield* store.get("noisy", "k2")).toEqual(Option.none());
        // Refused without evicting: the namespace keeps what it held.
        expect(yield* store.get("noisy", "small")).toEqual(Option.some("1"));
        expect(yield* store.get("quiet", "k")).toEqual(Option.some("12345678"));
      })
    );
  });

  test("refuses a bound that is not a positive integer, or a namespace's above the cache's", () => {
    for (const bound of [0, -1, 1.5, Number.NaN]) {
      expect(() => makeMemoryCacheStore({ maxEntries: bound })).toThrow(RangeError);
      expect(() => makeMemoryCacheStore({ maxBytes: bound })).toThrow(RangeError);
      expect(() => makeMemoryCacheStore({ maxEntriesPerNamespace: bound })).toThrow(RangeError);
      expect(() => makeMemoryCacheStore({ maxBytesPerNamespace: bound })).toThrow(RangeError);
    }
    expect(() => makeMemoryCacheStore({ maxEntries: 10, maxEntriesPerNamespace: 11 })).toThrow(RangeError);
    expect(() => makeMemoryCacheStore({ maxBytes: 10, maxBytesPerNamespace: 11 })).toThrow(RangeError);
  });
});

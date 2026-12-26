import { describe, expect, test } from "bun:test";
import { cacheStoreContract } from "@neotamia/ntplatform-test-utils/cache";
import { Effect, Option } from "effect";
import { makeMemoryCacheStore } from "../../src";

cacheStoreContract("memory", { open: Effect.sync(() => makeMemoryCacheStore()) });

const entry = { tags: [] };

describe("memory cache store", () => {
  test("evicts the least recently used entry past maxEntries, across namespaces", async () => {
    const store = makeMemoryCacheStore({ maxEntries: 2 });
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* store.set("a", "first", "1", entry);
        yield* store.set("b", "second", "2", entry);
        // Reading `first` makes `second` the least recently used one.
        yield* store.get("a", "first");
        yield* store.set("a", "third", "3", entry);
        expect(yield* store.get("b", "second")).toEqual(Option.none());
        expect(yield* store.get("a", "first")).toEqual(Option.some("1"));
        expect(yield* store.get("a", "third")).toEqual(Option.some("3"));
      })
    );
  });

  test("an evicted entry leaves its tags", async () => {
    const store = makeMemoryCacheStore({ maxEntries: 1 });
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

  test("refuses a bound that is not a positive integer", () => {
    for (const maxEntries of [0, -1, 1.5, Number.NaN]) {
      expect(() => makeMemoryCacheStore({ maxEntries })).toThrow(RangeError);
    }
  });
});

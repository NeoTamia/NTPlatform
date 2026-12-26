import { afterAll, describe, expect, test } from "bun:test";
import { Plugin } from "@neotamia/ntplatform-sdk";
import { CacheUnavailable, makeCache } from "@neotamia/ntplatform-sdk/cache";
import { cacheStoreContract } from "@neotamia/ntplatform-test-utils/cache";
import { RedisClient } from "bun";
import { Cause, Effect, Exit, Option, Schema, Scope } from "effect";
import { makeRedisCacheStore } from "../../src";
import { SET } from "../../src/scripts";

const url = process.env.TEST_REDIS_URL;
if (!url) throw new Error("TEST_REDIS_URL is required");

// A prefix of this run only: the suite never touches keys it did not write, and removes its own.
const keyPrefix = `ntplatform-test-${crypto.randomUUID().slice(0, 8)}`;
const admin = new RedisClient(url);

/** Deletes this run's keys, one `SCAN` step after the other. */
async function cleanup(cursor: string): Promise<void> {
  const [next, keys] = await admin.scan(cursor, "MATCH", `${keyPrefix}*`, "COUNT", 500);
  if (keys.length > 0) await admin.del(...keys);
  if (next !== "0") await cleanup(next);
}

afterAll(async () => {
  await cleanup("0");
  admin.close();
});

// A small SCAN step so that prefix invalidation walks several of them.
cacheStoreContract("redis", { open: makeRedisCacheStore({ url, keyPrefix, scanCount: 2 }) });

const silent = { info: () => {}, warn: () => {}, error: () => {} };
const asPlugin = <A, E>(id: string, effect: Effect.Effect<A, E, Plugin>) =>
  Effect.provideService(effect, Plugin, { id, log: silent });

describe("redis cache store", () => {
  test("lays keys out under the host prefix and the plugin id, with Redis TTLs", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const cache = makeCache(yield* makeRedisCacheStore({ url, keyPrefix }));
          yield* asPlugin("layout", cache.set("user:1", Schema.String, "Ada", { ttl: "1 minute", tags: ["users"] }));
        })
      )
    );
    expect(await admin.hget(`${keyPrefix}:layout:v:user:1`, "v")).toBe('"Ada"');
    const ttl = await admin.send("PTTL", [`${keyPrefix}:layout:v:user:1`]);
    expect(ttl).toBeGreaterThan(50_000);
    expect(await admin.send("ZRANGE", [`${keyPrefix}:layout:z:users`, 0, -1])).toEqual([
      `${keyPrefix}:layout:v:user:1`,
    ]);
    expect(await admin.send("PTTL", [`${keyPrefix}:layout:z:users`])).toBeGreaterThan(50_000);
  });

  test("a tag index holds about its live entries under continuous writes, and expires with them", async () => {
    const tagIndex = `${keyPrefix}:churn:z:users`;
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const cache = makeCache(yield* makeRedisCacheStore({ url, keyPrefix }));
          for (let index = 0; index < 600; index++) {
            yield* asPlugin(
              "churn",
              cache.set(`user:${index}`, Schema.String, "v", { ttl: "200 millis", tags: ["users"] })
            );
            if (index % 10 === 9) yield* Effect.sleep(10);
          }
        })
      )
    );
    const members = Number(await admin.send("ZCARD", [tagIndex]));
    const live = (await admin.scan("0", "MATCH", `${keyPrefix}:churn:v:*`, "COUNT", 10_000))[1].length;
    // Members expire between the two reads: allow those of one write burst.
    expect(members).toBeLessThanOrEqual(live + 20);
    // Without pruning, all 600 would stay.
    expect(members).toBeLessThan(400);
    expect(Number(await admin.send("PTTL", [tagIndex]))).toBeLessThanOrEqual(200);
    await Bun.sleep(300);
    expect(await admin.exists(tagIndex)).toBe(false);
  });

  test("a tag index of entries rewritten with a TTL is no longer persistent", async () => {
    const index = `${keyPrefix}:rewrite:z:t`;
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const cache = makeCache(yield* makeRedisCacheStore({ url, keyPrefix }));
          for (const key of ["a", "b"]) yield* asPlugin("rewrite", cache.set(key, Schema.String, "v", { tags: ["t"] }));
          expect(yield* Effect.promise(() => admin.send("PTTL", [index]))).toBe(-1);
          for (const key of ["a", "b"]) {
            yield* asPlugin("rewrite", cache.set(key, Schema.String, "v", { ttl: "100 millis", tags: ["t"] }));
          }
        })
      )
    );
    expect(Number(await admin.send("PTTL", [index]))).toBeGreaterThan(0);
    expect(Number(await admin.send("ZCARD", [index]))).toBe(2);
    await Bun.sleep(200);
    expect(await admin.exists(index)).toBe(false);
  });

  test("refuses a TTL past its clock before writing anything", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* makeRedisCacheStore({ url, keyPrefix });
          yield* store.set("huge-ttl", "k", '"old"', { tags: ["t"] });
          // Past what MAX_CACHE_TTL_MILLIS lets through the service: only a direct caller can.
          const error = yield* Effect.flip(store.set("huge-ttl", "k", '"new"', { ttlMillis: 8.64e18, tags: ["u"] }));
          expect(error).toBeInstanceOf(CacheUnavailable);
          expect(yield* store.get("huge-ttl", "k")).toEqual(Option.some('"old"'));
          expect(yield* store.deleteTag("huge-ttl", "t")).toBe(1);
        })
      )
    );
  });

  test("reports an eviction policy that could drop tag indexes, and stays quiet when CONFIG is refused", async () => {
    const policies: string[] = [];
    const open = (target: string) =>
      Effect.runPromise(
        Effect.scoped(
          Effect.asVoid(makeRedisCacheStore({ url: target, onUnsafeEviction: policy => policies.push(policy) }))
        )
      );
    await open(url);
    expect(policies).toEqual([]);
    const previous = String(
      ((await admin.send("CONFIG", ["GET", "maxmemory-policy"])) as Record<string, string>)["maxmemory-policy"]
    );
    const user = `cache-test-${crypto.randomUUID().slice(0, 8)}`;
    try {
      await admin.send("CONFIG", ["SET", "maxmemory-policy", "allkeys-lru"]);
      await open(url);
      expect(policies).toEqual(["allkeys-lru"]);
      // A user that may not read the configuration: the policy is unknown, and nothing is said.
      await admin.send("ACL", ["SETUSER", user, "on", ">secret-for-tests", "~*", "+@all", "-config"]);
      const restricted = new URL(url);
      restricted.username = user;
      restricted.password = "secret-for-tests";
      await open(restricted.href);
      expect(policies).toEqual(["allkeys-lru"]);
    } finally {
      await admin.send("CONFIG", ["SET", "maxmemory-policy", previous]);
      await admin.send("ACL", ["DELUSER", user]);
    }
  });

  test("bounds the batches of invalidateTag while writers keep tagging", { timeout: 10_000 }, async () => {
    const index = `${keyPrefix}:busy:z:t`;
    const writer = new RedisClient(url);
    const writes = { stop: false, rounds: 0 };
    // 50 members a command on its own connection, against one a batch: without its bound, the
    // invalidation would never catch up, and never return.
    const writing = (async () => {
      while (!writes.stop) {
        const members = Array.from({ length: 50 }, (_, member) => [
          "+inf",
          `${keyPrefix}:busy:v:${writes.rounds}-${member}`,
        ]);
        // oxlint-disable-next-line no-await-in-loop -- one burst after the other, until told to stop.
        await writer.send("ZADD", [index, ...members.flat()]);
        writes.rounds++;
      }
    })();
    try {
      await Bun.sleep(5);
      const removed = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const cache = makeCache(yield* makeRedisCacheStore({ url, keyPrefix, tagBatchSize: 1 }));
            return yield* asPlugin("busy", cache.invalidateTag("t"));
          })
        )
      );
      // Members without an entry are dropped, not counted.
      expect(removed).toBe(0);
      expect(Number(await admin.send("ZCARD", [index]))).toBeGreaterThan(0);
    } finally {
      writes.stop = true;
      await writing;
      writer.close();
    }
  });

  test("keeps a tag member whose expiry is the current millisecond", async () => {
    // The real SET script, with a member scored at its own `now` added to the index first: the
    // only way to hit the boundary without controlling Redis' clock.
    const atNow = SET.replace(
      /^local now = .*$/mu,
      "$&\nredis.call('ZADD', ARGV[1] .. 'edge', string.format('%.0f', now), 'still-live')"
    );
    const tags = `${keyPrefix}:edge:z:`;
    await admin.send("EVAL", [atNow, 1, `${keyPrefix}:edge:v:k`, tags, '"v"', 0, JSON.stringify(["edge"])]);
    expect(await admin.send("ZSCORE", [`${tags}edge`, "still-live"])).not.toBeNull();
  });

  test("invalidates a tag in batches", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const cache = makeCache(yield* makeRedisCacheStore({ url, keyPrefix, tagBatchSize: 2 }));
          for (let index = 0; index < 5; index++) {
            yield* asPlugin("batches", cache.set(`k${index}`, Schema.String, "v", { tags: ["t"] }));
          }
          expect(yield* asPlugin("batches", cache.invalidateTag("t"))).toBe(5);
        })
      )
    );
    expect(await admin.exists(`${keyPrefix}:batches:z:t`)).toBe(false);
  });

  test("two hosts with different prefixes share a Redis without seeing each other", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const first = makeCache(yield* makeRedisCacheStore({ url, keyPrefix: `${keyPrefix}-a` }));
          const second = makeCache(yield* makeRedisCacheStore({ url, keyPrefix: `${keyPrefix}-b` }));
          yield* asPlugin("shared", first.set("key", Schema.String, "first"));
          expect(yield* asPlugin("shared", second.get("key", Schema.String))).toEqual(Option.none());
          expect(yield* asPlugin("shared", second.invalidatePrefix(""))).toBe(0);
          expect(yield* asPlugin("shared", first.get("key", Schema.String))).toEqual(Option.some("first"));
          yield* asPlugin("shared", first.invalidatePrefix(""));
        })
      )
    );
  });

  test("reloads its scripts after Redis forgot them", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const cache = makeCache(yield* makeRedisCacheStore({ url, keyPrefix }));
          yield* asPlugin("flush", cache.set("before", Schema.String, "v"));
          yield* Effect.promise(() => admin.send("SCRIPT", ["FLUSH"]));
          yield* asPlugin("flush", cache.set("after", Schema.String, "v", { tags: ["t"] }));
          expect(yield* asPlugin("flush", cache.invalidateTag("t"))).toBe(1);
        })
      )
    );
  });

  test("closes its connection when its scope closes", async () => {
    const scope = Effect.runSync(Scope.make());
    await Effect.runPromise(
      Scope.provide(
        Effect.gen(function* () {
          const store = yield* makeRedisCacheStore({ url, keyPrefix });
          yield* store.get("probe", "key");
        }),
        scope
      )
    );
    const before = String(await admin.send("CLIENT", ["LIST"]));
    await Effect.runPromise(Scope.close(scope, Exit.void));
    await Bun.sleep(50);
    const after = String(await admin.send("CLIENT", ["LIST"]));
    expect(after.split("\n").length).toBeLessThan(before.split("\n").length);
  });

  test("fails with CacheUnavailable when Redis does not answer", async () => {
    // Nothing listens on port 1: connecting fails fast.
    const exit = await Effect.runPromiseExit(
      Effect.scoped(makeRedisCacheStore({ url: "redis://127.0.0.1:1", operationTimeout: "500 millis" }))
    );
    const error = Exit.isFailure(exit) ? Cause.findErrorOption(exit.cause) : Option.none();
    expect(Option.getOrUndefined(error)).toBeInstanceOf(CacheUnavailable);
    expect(Option.getOrUndefined(error)).toMatchObject({ operation: "connect" });
  });
});

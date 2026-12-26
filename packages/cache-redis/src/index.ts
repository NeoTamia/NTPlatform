/**
 * Redis cache backend, on Bun's native client (`Bun.RedisClient`): entries are shared by every
 * host that uses the same Redis and key prefix, and outlive a restart.
 *
 * Keys live under `<keyPrefix>:<plugin id>:`, so several hosts can share one Redis with different
 * prefixes. TTLs are Redis' own (`PEXPIRE`). Tags are sorted sets scored by expiry, kept consistent
 * and bounded by Lua scripts (see `scripts.ts`). Works with Redis 7 or later and with Valkey,
 * standalone: Redis Cluster is not supported.
 *
 * Run Redis with `maxmemory-policy noeviction` (its default). Under `allkeys-*` or `volatile-*`,
 * Redis may evict a tag index while its entries live on: `invalidateTag` then misses them. When the
 * server lets it read its configuration, the backend reports another policy once connected
 * (`onUnsafeEviction`).
 *
 * Prefix invalidation walks the keys with `SCAN`, never `KEYS`, so it does not block the server;
 * entries written while it runs may survive it. `SCAN MATCH` filters after reading: each
 * invalidation reads every key of the Redis database, other hosts' and other applications'
 * included. Give the cache a database of its own (`redis://host:6379/2`), or a Redis of its own
 * when prefixes are invalidated often.
 *
 * Every command is bounded by `operationTimeout`: a Redis that does not answer fails the call with
 * `CacheUnavailable` instead of holding the request. It does not mean nothing changed: a command
 * that timed out, or whose answer was lost with the connection, may still have run (a `set` may
 * have written, a `delete` removed). The client reconnects on its own; once it gives up, the next
 * command connects again. The connection closes with the layer's scope, when
 * the host stops, after its plugins.
 *
 * @module
 */
import { isPluginId } from "@neotamia/ntplatform-sdk";
import {
  CacheStore,
  CacheUnavailable,
  type CacheOperation,
  type CacheStoreShape,
} from "@neotamia/ntplatform-sdk/cache";
import { RedisClient } from "bun";
import { Duration, Effect, Layer, Option, type Scope } from "effect";
import { DELETE, DELETE_TAG, SET } from "./scripts";

export interface RedisCacheOptions {
  /** `redis://`, `rediss://` (TLS) or `redis+unix://` URL, credentials and database included. */
  readonly url: string;
  /**
   * First segment of every key: give each host, or each environment, sharing a Redis its own.
   * Letters, digits, `.`, `_` and `-`, at most 64. Defaults to `ntplatform`.
   */
  readonly keyPrefix?: string;
  /** How long one command may take, connecting included. Defaults to 2 seconds. */
  readonly operationTimeout?: Duration.Input;
  /** Keys a `SCAN` step asks for while invalidating a prefix. Defaults to 500. */
  readonly scanCount?: number;
  /** Members of a tag one script handles while invalidating it. Defaults to 500. */
  readonly tagBatchSize?: number;
  /**
   * Called once connected when Redis may evict keys on its own (`maxmemory-policy` other than
   * `noeviction`), with the policy. Not called when Redis refuses `CONFIG GET` (managed Redis,
   * restricted ACL): the policy is then unknown.
   */
  readonly onUnsafeEviction?: (policy: string) => void;
}

/** Key prefix when `keyPrefix` is not given. */
export const DEFAULT_KEY_PREFIX = "ntplatform";

/**
 * What a key prefix may be: 1 to 64 letters, digits, `.`, `_` or `-`. No `:`, so that two hosts'
 * namespaces cannot overlap.
 */
export const KEY_PREFIX_PATTERN = /^[A-Za-z0-9._-]{1,64}$/u;

/** Where the keys of one namespace live. */
interface Layout {
  readonly value: (key: string) => string;
  /** Prefix of every value key. */
  readonly values: string;
  /** Prefix of every tag set. */
  readonly tags: string;
}

/** A script as `EVALSHA` names it. */
interface Script {
  readonly source: string;
  readonly sha: string;
}

const script = (source: string): Script => ({
  source,
  sha: new Bun.CryptoHasher("sha1").update(source).digest("hex"),
});

const scripts = { set: script(SET), delete: script(DELETE), deleteTag: script(DELETE_TAG) };

/** The policy in a `CONFIG GET maxmemory-policy` reply: a map (RESP3) or a flat array (RESP2). */
function evictionPolicyOf(reply: unknown): string | undefined {
  const value = Array.isArray(reply)
    ? reply[1]
    : typeof reply === "object" && reply !== null
      ? (reply as Record<string, unknown>)["maxmemory-policy"]
      : undefined;
  return typeof value === "string" ? value : undefined;
}

/** An integer reply, which a big number makes a bigint. */
const count = (reply: unknown): number => (typeof reply === "number" ? reply : Number(reply));

/** A literal prefix as a `SCAN MATCH` glob: the glob's special characters are escaped. */
const globOf = (literal: string): string => literal.replaceAll(/[\\*?[\]]/gu, "\\$&");

/**
 * A Redis backend, connected; the connection closes with the scope.
 *
 * @throws RangeError when `keyPrefix` or `scanCount` is invalid.
 */
export function makeRedisCacheStore(
  options: RedisCacheOptions
): Effect.Effect<CacheStoreShape, CacheUnavailable, Scope.Scope> {
  const keyPrefix = options.keyPrefix ?? DEFAULT_KEY_PREFIX;
  if (!KEY_PREFIX_PATTERN.test(keyPrefix)) {
    throw new RangeError("keyPrefix must be 1 to 64 letters, digits, '.', '_' or '-'");
  }
  const scanCount = options.scanCount ?? 500;
  if (!Number.isSafeInteger(scanCount) || scanCount < 1) throw new RangeError("scanCount must be a positive integer");
  const tagBatchSize = options.tagBatchSize ?? 500;
  if (!Number.isSafeInteger(tagBatchSize) || tagBatchSize < 1) {
    throw new RangeError("tagBatchSize must be a positive integer");
  }
  const timeout = Duration.fromInputUnsafe(options.operationTimeout ?? "2 seconds");

  /** Where the keys of a namespace live. Plugin ids hold no `:`: namespaces cannot overlap. */
  const layout = (namespace: string): Layout => {
    if (!isPluginId(namespace)) throw new RangeError(`Invalid cache namespace "${namespace}"`);
    const base = `${keyPrefix}:${namespace}:`;
    return { value: (key: string) => `${base}v:${key}`, values: `${base}v:`, tags: `${base}z:` };
  };

  /** Runs `use` with the layout of `namespace`: a namespace that is not a plugin id is a defect. */
  const within = <A>(namespace: string, use: (keys: Layout) => Effect.Effect<A, CacheUnavailable>) =>
    Effect.suspend(() => use(layout(namespace)));

  return Effect.gen(function* () {
    const client = yield* Effect.acquireRelease(
      Effect.sync(
        () =>
          new RedisClient(options.url, {
            connectionTimeout: Duration.toMillis(timeout),
            autoReconnect: true,
            enableAutoPipelining: true,
          })
      ),
      connection => Effect.sync(() => connection.close())
    );

    let connecting: Promise<void> | undefined;
    /** Connects when the client is not, once for every caller waiting. */
    const connected = (): Promise<void> => {
      if (client.connected) return Promise.resolve();
      connecting ??= client.connect().finally(() => (connecting = undefined));
      return connecting;
    };

    /**
     * Runs one command (or script) within the timeout. A failure says the answer did not come back,
     * not that Redis did nothing: the command may have run.
     */
    const command = <A>(operation: CacheOperation, run: () => Promise<A>): Effect.Effect<A, CacheUnavailable> =>
      Effect.tryPromise({
        try: async () => {
          await connected();
          return await run();
        },
        catch: cause => new CacheUnavailable({ operation, cause }),
      }).pipe(
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () => Effect.fail(new CacheUnavailable({ operation, cause: "timeout" })),
        })
      );

    /** `EVALSHA`, loading the script with `EVAL` when Redis does not know it (yet, or any more). */
    const evaluate = async (
      { source, sha }: Script,
      keys: readonly string[],
      args: readonly (string | number)[]
    ): Promise<unknown> => {
      try {
        return await client.send("EVALSHA", [sha, keys.length, ...keys, ...args]);
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes("NOSCRIPT")) throw error;
        return await client.send("EVAL", [source, keys.length, ...keys, ...args]);
      }
    };

    yield* command("connect", connected);
    // An index evicted under memory pressure loses its entries for `invalidateTag`: they survive
    // the invalidation. Only `noeviction` keeps indexes and entries together.
    const policy = yield* command("connect", () => client.send("CONFIG", ["GET", "maxmemory-policy"])).pipe(
      Effect.map(reply => evictionPolicyOf(reply)),
      Effect.orElseSucceed(() => undefined)
    );
    if (policy !== undefined && policy !== "noeviction") options.onUnsafeEviction?.(policy);

    const store: CacheStoreShape = {
      get: (namespace, key) =>
        within(namespace, keys =>
          command("get", () => client.hget(keys.value(key), "v")).pipe(Effect.map(Option.fromNullishOr))
        ),
      set: (namespace, key, value, { ttlMillis, tags }) =>
        within(namespace, keys =>
          command("set", () =>
            evaluate(scripts.set, [keys.value(key)], [keys.tags, value, ttlMillis ?? 0, JSON.stringify(tags)])
          ).pipe(Effect.asVoid)
        ),
      delete: (namespace, key, { ifValue } = {}) =>
        within(namespace, keys =>
          command("delete", () =>
            evaluate(scripts.delete, [keys.value(key)], ifValue === undefined ? [keys.tags] : [keys.tags, ifValue])
          ).pipe(Effect.map(reply => count(reply) > 0))
        ),
      deletePrefix: (namespace, prefix) =>
        within(namespace, keys => {
          const pattern = `${globOf(keys.values + prefix)}*`;
          // One bounded command per step: a large namespace never holds the server, or one timeout.
          const step = (cursor: string, removed: number): Effect.Effect<number, CacheUnavailable> =>
            Effect.gen(function* () {
              const [next, found] = yield* command("invalidatePrefix", () =>
                client.scan(cursor, "MATCH", pattern, "COUNT", scanCount)
              );
              const deleted =
                found.length === 0
                  ? 0
                  : count(yield* command("invalidatePrefix", () => evaluate(scripts.delete, found, [keys.tags])));
              return next === "0" ? removed + deleted : yield* step(next, removed + deleted);
            });
          return step("0", 0);
        }),
      deleteTag: (namespace, tag) =>
        within(namespace, keys => {
          // One script per batch: a large tag never holds the server, or one timeout. As many
          // batches as the index held when the call started, and one more: writers that keep
          // tagging entries meanwhile cannot hold the call forever. Entries they tag after it
          // started may survive it.
          const batch = (removed: number, left: number): Effect.Effect<number, CacheUnavailable> =>
            Effect.gen(function* () {
              const reply = yield* command("invalidateTag", () =>
                evaluate(scripts.deleteTag, [keys.tags + tag], [tag, keys.tags, tagBatchSize])
              );
              const [deleted, handled] = Array.isArray(reply) ? reply.map(count) : [0, 0];
              const total = removed + (deleted ?? 0);
              return (handled ?? 0) < tagBatchSize || left <= 1 ? total : yield* batch(total, left - 1);
            });
          return command("invalidateTag", () => client.send("ZCARD", [keys.tags + tag])).pipe(
            Effect.flatMap(members => batch(0, Math.floor(count(members) / tagBatchSize) + 1))
          );
        }),
    };
    return store;
  });
}

/** The Redis backend as the host's {@link CacheStore}. Building it connects, or fails. */
export const redisCacheStore = (options: RedisCacheOptions): Layer.Layer<CacheStore, CacheUnavailable> =>
  Layer.effect(CacheStore, makeRedisCacheStore(options));

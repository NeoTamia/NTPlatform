/**
 * In-process cache backend: entries live in the host's memory, are lost when it stops and are not
 * shared between hosts. Use it for a single host, in development and in tests.
 *
 * The cache is a bounded LRU: past `maxEntries`, writing an entry evicts the least recently used
 * one, whatever its namespace. Values are the encoded strings the `Cache` service hands over, so a
 * value read is a copy, as with a remote backend. Expired entries are dropped when read or evicted.
 *
 * @module
 */
import { CacheStore, type CacheStoreShape } from "@neotamia/ntplatform-sdk/cache";
import { Clock, Effect, Layer, Option } from "effect";

export interface MemoryCacheOptions {
  /** Most entries held, across every plugin. Defaults to 10 000. */
  readonly maxEntries?: number;
}

/** Entries held when `maxEntries` is not given. */
export const DEFAULT_MAX_ENTRIES = 10_000;

interface Entry {
  readonly namespace: Namespace;
  readonly key: string;
  readonly value: string;
  readonly expiresAt: number | undefined;
  readonly tags: readonly string[];
}

interface Namespace {
  readonly entries: Map<string, Entry>;
  readonly tags: Map<string, Set<string>>;
}

/**
 * A memory backend. Each call makes a separate cache.
 *
 * @throws RangeError when `maxEntries` is not a positive integer.
 */
export function makeMemoryCacheStore(options: MemoryCacheOptions = {}): CacheStoreShape {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
    throw new RangeError(`maxEntries must be a positive integer, got ${maxEntries}`);
  }
  const namespaces = new Map<string, Namespace>();
  // Least recently used first: a `Set` iterates in insertion order, and a touch re-inserts.
  const recency = new Set<Entry>();

  const namespaceOf = (name: string): Namespace => {
    let namespace = namespaces.get(name);
    if (!namespace) {
      namespace = { entries: new Map(), tags: new Map() };
      namespaces.set(name, namespace);
    }
    return namespace;
  };

  const remove = (entry: Entry): void => {
    const { namespace } = entry;
    if (namespace.entries.get(entry.key) !== entry) return;
    namespace.entries.delete(entry.key);
    recency.delete(entry);
    for (const tag of entry.tags) {
      const keys = namespace.tags.get(tag);
      keys?.delete(entry.key);
      if (keys?.size === 0) namespace.tags.delete(tag);
    }
  };

  /** The live entry at `key`, or `undefined`. An expired one is removed on the way. */
  const live = (name: string, key: string, now: number): Entry | undefined => {
    const entry = namespaces.get(name)?.entries.get(key);
    if (entry?.expiresAt !== undefined && entry.expiresAt <= now) {
      remove(entry);
      return undefined;
    }
    return entry;
  };

  return {
    get: (name, key) =>
      Effect.map(Clock.currentTimeMillis, now => {
        const entry = live(name, key, now);
        if (!entry) return Option.none();
        recency.delete(entry);
        recency.add(entry);
        return Option.some(entry.value);
      }),
    set: (name, key, value, { ttlMillis, tags }) =>
      Effect.map(Clock.currentTimeMillis, now => {
        const namespace = namespaceOf(name);
        const previous = namespace.entries.get(key);
        if (previous) remove(previous);
        const entry: Entry = {
          namespace,
          key,
          value,
          expiresAt: ttlMillis === undefined ? undefined : now + ttlMillis,
          tags: [...tags],
        };
        namespace.entries.set(key, entry);
        recency.add(entry);
        for (const tag of entry.tags) {
          const keys = namespace.tags.get(tag) ?? new Set<string>();
          keys.add(key);
          namespace.tags.set(tag, keys);
        }
        for (const oldest of recency) {
          if (recency.size <= maxEntries) break;
          remove(oldest);
        }
      }),
    delete: (name, key) =>
      Effect.map(Clock.currentTimeMillis, now => {
        const entry = live(name, key, now);
        if (entry) remove(entry);
        return entry !== undefined;
      }),
    deletePrefix: (name, prefix) =>
      Effect.map(Clock.currentTimeMillis, now => {
        const namespace = namespaces.get(name);
        if (!namespace) return 0;
        let removed = 0;
        for (const [key, entry] of namespace.entries) {
          if (!key.startsWith(prefix)) continue;
          const expired = entry.expiresAt !== undefined && entry.expiresAt <= now;
          remove(entry);
          if (!expired) removed++;
        }
        return removed;
      }),
    deleteTag: (name, tag) =>
      Effect.map(Clock.currentTimeMillis, now => {
        const namespace = namespaces.get(name);
        let removed = 0;
        // Removing an entry deletes it from this set: a `Set` iteration goes on past a deleted member.
        for (const key of namespace?.tags.get(tag) ?? []) {
          const entry = namespace?.entries.get(key);
          if (!entry) continue;
          const expired = entry.expiresAt !== undefined && entry.expiresAt <= now;
          remove(entry);
          if (!expired) removed++;
        }
        return removed;
      }),
  };
}

/** The memory backend as the host's {@link CacheStore}. */
export const memoryCacheStore = (options: MemoryCacheOptions = {}): Layer.Layer<CacheStore> =>
  Layer.sync(CacheStore, () => makeMemoryCacheStore(options));

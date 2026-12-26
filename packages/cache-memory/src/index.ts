/**
 * In-process cache backend: entries live in the host's memory, are lost when it stops and are not
 * shared between hosts. Use it for a single host, in development and in tests.
 *
 * The cache is bounded twice. Each namespace (plugin) holds at most `maxEntriesPerNamespace`
 * entries and `maxBytesPerNamespace` bytes: past either, a write evicts that namespace's own least
 * recently used entries. The whole cache holds at most `maxEntries` entries and `maxBytes` bytes:
 * past either, expired entries go first, then the least recently used entries of the namespace
 * that holds the most (the writer, on a tie). However many plugins write, the ones that hold
 * little keep their entries: only the biggest namespaces shrink. Bytes are those of the keys, values and tags in UTF-8, an estimate of
 * what the cache holds, not of the process's memory. An entry larger than its namespace's budget
 * is not stored, and evicts nothing (the value it replaces goes). Values are the encoded strings the `Cache` service hands over, so a value read is
 * a copy, as with a remote backend. Expired entries are dropped when read or evicted.
 *
 * @module
 */
import { CacheStore, type CacheStoreShape } from "@neotamia/ntplatform-sdk/cache";
import { Clock, Effect, Layer, Option } from "effect";

export interface MemoryCacheOptions {
  /** Most entries held, across every plugin. Defaults to 10 000. */
  readonly maxEntries?: number;
  /** Most bytes held, across every plugin. Defaults to 64 MiB. */
  readonly maxBytes?: number;
  /** Most entries one plugin holds. Defaults to half of `maxEntries`, rounded up. */
  readonly maxEntriesPerNamespace?: number;
  /** Most bytes one plugin holds. Defaults to half of `maxBytes`, rounded up. */
  readonly maxBytesPerNamespace?: number;
}

/** Entries held when `maxEntries` is not given. */
export const DEFAULT_MAX_ENTRIES = 10_000;
/** Bytes held when `maxBytes` is not given. */
export const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;

interface Entry {
  readonly namespace: Namespace;
  readonly key: string;
  readonly value: string;
  readonly expiresAt: number | undefined;
  readonly tags: readonly string[];
  readonly bytes: number;
}

interface Namespace {
  readonly entries: Map<string, Entry>;
  readonly tags: Map<string, Set<string>>;
  /** Least recently used first: a `Set` iterates in insertion order, and a touch re-inserts. */
  readonly recency: Set<Entry>;
  bytes: number;
}

function positive(name: string, value: number, max = Number.MAX_SAFE_INTEGER): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new RangeError(
      `${name} must be a positive integer${max < Number.MAX_SAFE_INTEGER ? ` up to ${max}` : ""}, got ${value}`
    );
  }
  return value;
}

const sizeOf = (key: string, value: string, tags: readonly string[]): number =>
  tags.reduce((total, tag) => total + Buffer.byteLength(tag), Buffer.byteLength(key) + Buffer.byteLength(value));

/** Makes `entry` its namespace's most recently used one. */
function touch(entry: Entry): void {
  entry.namespace.recency.delete(entry);
  entry.namespace.recency.add(entry);
}

/**
 * A memory backend. Each call makes a separate cache.
 *
 * @throws RangeError when a bound is not a positive integer, or a namespace's exceeds the cache's.
 */
export function makeMemoryCacheStore(options: MemoryCacheOptions = {}): CacheStoreShape {
  const maxEntries = positive("maxEntries", options.maxEntries ?? DEFAULT_MAX_ENTRIES);
  const maxBytes = positive("maxBytes", options.maxBytes ?? DEFAULT_MAX_BYTES);
  const namespaceEntries = positive(
    "maxEntriesPerNamespace",
    options.maxEntriesPerNamespace ?? Math.ceil(maxEntries / 2),
    maxEntries
  );
  const namespaceBytes = positive(
    "maxBytesPerNamespace",
    options.maxBytesPerNamespace ?? Math.ceil(maxBytes / 2),
    maxBytes
  );
  const namespaces = new Map<string, Namespace>();
  let count = 0;
  let bytes = 0;

  const namespaceOf = (name: string): Namespace => {
    let namespace = namespaces.get(name);
    if (!namespace) {
      namespace = { entries: new Map(), tags: new Map(), recency: new Set(), bytes: 0 };
      namespaces.set(name, namespace);
    }
    return namespace;
  };

  const remove = (entry: Entry): void => {
    const { namespace } = entry;
    if (namespace.entries.get(entry.key) !== entry) return;
    namespace.entries.delete(entry.key);
    namespace.recency.delete(entry);
    count--;
    namespace.bytes -= entry.bytes;
    bytes -= entry.bytes;
    for (const tag of entry.tags) {
      const keys = namespace.tags.get(tag);
      keys?.delete(entry.key);
      if (keys?.size === 0) namespace.tags.delete(tag);
    }
  };

  /**
   * The namespace holding the most entries, or bytes when the bytes are over: the one the whole
   * cache evicts from. The writer wins a tie: it pays first.
   */
  const biggest = (writer: Namespace, byBytes: boolean): Namespace => {
    const size = (namespace: Namespace) => (byBytes ? namespace.bytes : namespace.entries.size);
    let found = writer;
    for (const namespace of namespaces.values()) if (size(namespace) > size(found)) found = namespace;
    return found;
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
        touch(entry);
        return Option.some(entry.value);
      }),
    set: (name, key, value, { ttlMillis, tags }) =>
      Effect.map(Clock.currentTimeMillis, now => {
        const namespace = namespaceOf(name);
        const previous = namespace.entries.get(key);
        if (previous) remove(previous);
        const size = sizeOf(key, value, tags);
        // Refused before anything is evicted: storing it would empty the namespace, then drop it.
        if (size > namespaceBytes) return;
        const entry: Entry = {
          namespace,
          key,
          value,
          expiresAt: ttlMillis === undefined ? undefined : now + ttlMillis,
          tags: [...tags],
          bytes: size,
        };
        namespace.entries.set(key, entry);
        touch(entry);
        count++;
        namespace.bytes += size;
        bytes += size;
        for (const tag of entry.tags) {
          const keys = namespace.tags.get(tag) ?? new Set<string>();
          keys.add(key);
          namespace.tags.set(tag, keys);
        }
        // The writer pays first, from its own entries; then the biggest namespace.
        for (const oldest of namespace.recency) {
          if (namespace.entries.size <= namespaceEntries && namespace.bytes <= namespaceBytes) break;
          remove(oldest);
        }
        // Expired entries go before any live one: a sweep, only when the cache is over a bound.
        if (count > maxEntries || bytes > maxBytes) {
          for (const held of namespaces.values()) {
            for (const each of held.recency) if (each.expiresAt !== undefined && each.expiresAt <= now) remove(each);
          }
        }
        const over = () => count > maxEntries || bytes > maxBytes;
        // `remove` lowers `count` and `bytes`.
        while (over()) {
          const oldest = biggest(namespace, bytes > maxBytes)
            .recency.values()
            .next().value;
          if (!oldest) break;
          remove(oldest);
        }
      }),
    delete: (name, key, { ifValue } = {}) =>
      Effect.map(Clock.currentTimeMillis, now => {
        const entry = live(name, key, now);
        if (!entry || (ifValue !== undefined && entry.value !== ifValue)) return false;
        remove(entry);
        return true;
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

import { Data } from "effect";

/** What a cache operation was doing when it failed. */
export type CacheOperation = "connect" | "get" | "set" | "delete" | "invalidatePrefix" | "invalidateTag";

/**
 * The cache backend did not answer: unreachable, timed out or refused the command. A cache is an
 * optimization, so callers usually fall back to the source of truth. `cause` stays server-side: it
 * is for logs, never for clients.
 */
export class CacheUnavailable extends Data.TaggedError("CacheUnavailable")<{
  readonly operation: CacheOperation;
  readonly cause?: unknown;
}> {
  override get message(): string {
    return `The cache backend failed during ${this.operation}`;
  }
}

/** A key, prefix, tag, TTL or value the cache refuses. The calling code is wrong, not the backend. */
export class InvalidCacheArgument extends Data.TaggedError("InvalidCacheArgument")<{
  readonly argument: "key" | "prefix" | "tag" | "ttl" | "value";
  readonly reason: string;
}> {
  override get message(): string {
    return `Invalid cache ${this.argument}: ${this.reason}`;
  }
}

/** The value given to `set` does not encode with its schema. Nothing was written. */
export class CacheValueInvalid extends Data.TaggedError("CacheValueInvalid")<{
  readonly cause: unknown;
}> {
  override get message(): string {
    return "The cached value does not encode with its schema";
  }
}

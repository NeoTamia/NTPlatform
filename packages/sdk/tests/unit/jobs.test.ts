import { describe, expect, test } from "bun:test";
import {
  backoffDelay,
  checkRateLimits,
  child,
  defineJob,
  encodeFlow,
  expiredLeaseKeys,
  InvalidJobPayload,
  JobInterrupted,
  leaseExpiryIntervalMs,
  RateLimitMismatch,
  type JobClient,
  type JobContext,
} from "@neotamia/ntplatform-sdk/jobs";
import { Context, Duration, Effect, Schema, type Scope } from "effect";

class Places extends Context.Service<Places, { readonly rating: (id: string) => Effect.Effect<number> }>()(
  "test/Places"
) {}
class Scores extends Context.Service<Scores, { readonly save: (n: number) => Effect.Effect<void> }>()("test/Scores") {}

const Place = Schema.Struct({ placeId: Schema.String });
const enrich = defineJob({
  name: "enrich",
  payload: Place,
  result: Schema.Number,
  handler: ({ placeId }) => Places.use(places => places.rating(placeId)),
});
const score = defineJob({
  name: "score",
  payload: Schema.Struct({}),
  handler: (_, context: JobContext) =>
    context.children(enrich).pipe(Effect.flatMap(ratings => Scores.use(scores => scores.save(ratings.length)))),
});

describe("defineJob", () => {
  test("resolves the defaults", () => {
    expect(score.settings).toEqual({
      attempts: 3,
      backoff: { type: "exponential", delay: Duration.seconds(1), maxDelay: Duration.hours(1) },
      timeout: Duration.minutes(5),
      concurrency: 1,
    });
  });

  test("refuses a name that is not kebab-case, and settings out of range", () => {
    const fields = { payload: Place, handler: () => Effect.void };
    expect(() => defineJob({ ...fields, name: "Enrich" })).toThrow('Invalid job name "Enrich"');
    expect(() => defineJob({ ...fields, name: "a:b" })).toThrow("use kebab-case");
    expect(() => defineJob({ ...fields, name: "x", attempts: 0 })).toThrow('Invalid attempts of job "x"');
    expect(() => defineJob({ ...fields, name: "x", concurrency: 1.5 })).toThrow("Invalid concurrency");
    expect(() => defineJob({ ...fields, name: "x", timeout: "0 millis" })).toThrow("Invalid timeout");
    expect(() => defineJob({ ...fields, name: "x", rateLimit: { limit: 0, interval: "1 second" } })).toThrow(
      "Invalid rate limit"
    );
    expect(() =>
      defineJob({ ...fields, name: "x", rateLimit: { limit: 1, interval: "1 second", key: "Google" } })
    ).toThrow("Invalid rate limit");
    // Over 2^31 - 1 ms, a delay no longer fits a timer, nor the backends' integer columns.
    expect(() => defineJob({ ...fields, name: "x", backoff: { delay: "25 days" } })).toThrow("Invalid backoff");
    expect(() => defineJob({ ...fields, name: "x", timeout: "25 days" })).toThrow("Invalid timeout");
    expect(() => defineJob({ ...fields, name: "x", backoff: { delay: "1 minute", maxDelay: "1 second" } })).toThrow(
      "Invalid backoff"
    );
  });

  test("decodes the payload, runs the handler and encodes the result", async () => {
    const context = {} as JobContext;
    const run = enrich
      .process({ placeId: "p1" }, context)
      .pipe(Effect.provideService(Places, { rating: id => Effect.succeed(id.length) }));
    expect(await Effect.runPromise(run)).toBe(2);
    const invalid = await Effect.runPromise(
      Effect.flip(
        enrich.process({ id: 1 }, context).pipe(Effect.provideService(Places, { rating: () => Effect.succeed(0) }))
      )
    );
    expect(invalid).toBeInstanceOf(InvalidJobPayload);
    expect(enrich.isRetryable(invalid)).toBe(false);
  });
});

test("backoffDelay doubles from the first delay up to maxDelay, or keeps it", () => {
  const exponential = { type: "exponential", delay: Duration.millis(100), maxDelay: Duration.millis(500) } as const;
  expect([1, 2, 3, 4, 60].map(n => Duration.toMillis(backoffDelay(exponential, n)))).toEqual([100, 200, 400, 500, 500]);
  expect(Duration.toMillis(backoffDelay({ ...exponential, type: "fixed" }, 4))).toBe(100);
});

test("lease expiry selects the leases not renewed within half the lease", () => {
  const running = new Map([
    ["fresh", { renewedAt: 501 }],
    ["boundary", { renewedAt: 500 }],
    ["stale", { renewedAt: 499 }],
  ]);
  expect(expiredLeaseKeys(running, 1_000, 1_000)).toEqual(["boundary", "stale"]);
  expect(leaseExpiryIntervalMs(1_000)).toBe(50);
});

/** The rate limit key of a job, with or without one of its own. */
const limitKeyOf = (key?: string) =>
  defineJob({
    name: "details",
    payload: Place,
    rateLimit: { limit: 10, interval: "1 second", ...(key === undefined ? {} : { key }) },
    handler: () => Effect.void,
  }).settings.rateLimit?.key;

test("a rate limit counts against the job's own queue unless it names a shared key", () => {
  expect(limitKeyOf()).toBe("details");
  expect(limitKeyOf("google-places")).toBe("google-places");
});

test("an attempt interrupted by its own handler is retried", () => {
  expect(enrich.isRetryable(new JobInterrupted({ job: "enrich" }))).toBe(true);
});

test("encodeFlow derives the keys of the children from the parent's", async () => {
  const flow = await Effect.runPromise(
    encodeFlow(
      score,
      {},
      {
        key: "reunion",
        children: [child(enrich, { placeId: "a" }), child(enrich, { placeId: "b" }, { key: "own" })],
        onChildFailure: "ignore",
      }
    )
  );
  expect(flow.key).toBe("reunion");
  expect(flow.onChildFailure).toBe("ignore");
  expect(flow.children.map(each => [each.key, each.payload])).toEqual([
    ["reunion/0", { placeId: "a" }],
    ["own", { placeId: "b" }],
  ]);
});

/** Types only: never run. */
function typedWork(jobs: JobClient) {
  const both = jobs.work(enrich, score);
  // @ts-expect-error -- Scores is missing.
  const partial: Effect.Effect<void, unknown, Places | Scope.Scope> = both;
  // @ts-expect-error -- the payload must match the job's schema.
  void jobs.enqueue(enrich, { place: "a" });
  return partial;
}

test("work requires the services of every handler", () => {
  expect(typeof typedWork).toBe("function");
});

/** A job limited to `limit` starts a second, on `key` or its own name. */
const limitedJob = (name: string, limit: number, key?: string) =>
  defineJob({
    name,
    payload: Place,
    rateLimit: { limit, interval: "1 second", ...(key === undefined ? {} : { key }) },
    handler: () => Effect.void,
  });

test("checkRateLimits refuses a shared key with other settings, and records nothing then", async () => {
  const known = new Map<string, { readonly limit: number; readonly interval: Duration.Duration }>();
  await Effect.runPromise(checkRateLimits(known, [limitedJob("fetch", 3), limitedJob("fetch-bulk", 3, "fetch")]));
  expect([...known.keys()]).toEqual(["fetch"]);
  const refused = await Effect.runPromise(
    Effect.flip(checkRateLimits(known, [limitedJob("photos", 2), limitedJob("fetch-again", 5, "fetch")]))
  );
  expect(refused).toBeInstanceOf(RateLimitMismatch);
  expect([...known.keys()]).toEqual(["fetch"]);
});

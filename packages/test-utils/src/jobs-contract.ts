/**
 * Contract of the jobs port (`@neotamia/ntplatform-sdk/jobs`): the same tests, played against
 * every backend. A backend's integration test calls {@link jobsContract} with a way to open it.
 *
 * Every test works as a plugin of its own, with a fresh id: tests never see each other's queues,
 * and the backend's storage needs no cleanup between them.
 *
 * @module
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Plugin, type Logger } from "@neotamia/ntplatform-sdk";
import {
  child,
  defineJob,
  type JobClient,
  type JobDefinition,
  type JobInfo,
  type JobsBackend,
} from "@neotamia/ntplatform-sdk/jobs";
import { Data, Duration, Effect, Exit, Option, Schema, Scope } from "effect";

/** Settings every backend accepts, shortened for tests. */
export interface ContractBackendOptions {
  /** How long running jobs get when their plugin stops. */
  readonly gracePeriod: Duration.Input;
  /** How long a job taken by a host stays its own without a renewal. */
  readonly lease: Duration.Input;
}

export interface JobsContractTarget {
  readonly name: string;
  /** Opens a backend until the scope closes. Several may be open at once, as several hosts. */
  readonly make: (options: ContractBackendOptions) => Effect.Effect<JobsBackend, never, Scope.Scope>;
  /** Runs once after the suite, for instance to delete what the tests stored. */
  readonly cleanup?: () => Promise<void>;
}

/** A plugin of the test, with its jobs. */
export interface TestPlugin {
  readonly id: string;
  readonly jobs: JobClient;
  /** What the plugin's logger wrote. */
  readonly logs: { readonly level: string; readonly message: string; readonly data?: unknown }[];
  /** Runs an effect in the plugin's scope. */
  readonly run: <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) => Promise<A>;
  /** Closes the plugin's scope, as disabling the plugin does. */
  readonly close: () => Promise<void>;
}

export interface TestHost {
  readonly backend: JobsBackend;
  readonly plugin: (id?: string) => Promise<TestPlugin>;
  readonly close: () => Promise<void>;
}

const DEFAULTS: ContractBackendOptions = { gracePeriod: "300 millis", lease: "2 seconds" };

let sequence = 0;
/** A plugin id no other test uses: kebab-case, short enough for any backend's names. */
export const testPluginId = (): string =>
  `t${Date.now().toString(36)}-${(sequence++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Opens a backend, as a host would. */
export async function openHost(target: JobsContractTarget, options: Partial<ContractBackendOptions> = {}) {
  const scope = Effect.runSync(Scope.make());
  const backend = await Effect.runPromise(target.make({ ...DEFAULTS, ...options }).pipe(Scope.provide(scope)));
  const plugins: TestPlugin[] = [];
  const host: TestHost = {
    backend,
    plugin: async (id = testPluginId()) => {
      const pluginScope = Effect.runSync(Scope.make());
      const logs: TestPlugin["logs"] = [];
      const write =
        (level: string): Logger["info"] =>
        (message, data) =>
          logs.push({ level, message, ...(data === undefined ? {} : { data }) });
      const log: Logger = { info: write("info"), warn: write("warn"), error: write("error") };
      const jobs = await Effect.runPromise(
        backend.jobs.connect.pipe(Effect.provideService(Plugin, { id, log }), Scope.provide(pluginScope))
      );
      let closed = false;
      const plugin: TestPlugin = {
        id,
        jobs,
        logs,
        run: effect => Effect.runPromise(effect.pipe(Scope.provide(pluginScope))),
        close: async () => {
          if (closed) return;
          closed = true;
          await Effect.runPromise(Scope.close(pluginScope, Exit.void));
        },
      };
      plugins.push(plugin);
      return plugin;
    },
    close: async () => {
      await Promise.all(plugins.map(plugin => plugin.close()));
      await Effect.runPromise(Scope.close(scope, Exit.void));
    },
  };
  return host;
}

/** Waits until `check` returns a value, polling every 20 ms. */
export async function eventually<A>(
  check: () => Promise<A | undefined> | A | undefined,
  { timeout = 10_000, what = "the condition" }: { timeout?: number; what?: string } = {}
): Promise<A> {
  const deadline = Date.now() + timeout;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- polling: one check after the other.
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- same.
    await Bun.sleep(20);
  }
}

/** The job's info once it is in one of `states`. */
export function settled<P, A, R>(
  plugin: TestPlugin,
  job: JobDefinition<P, A, R>,
  id: string,
  states: readonly JobInfo<A>["state"][] = ["completed", "failed"],
  timeout = 10_000
): Promise<JobInfo<A>> {
  return eventually(
    async () => {
      const info = await plugin.run(plugin.jobs.get(job, id));
      return Option.isSome(info) && states.includes(info.value.state) ? info.value : undefined;
    },
    { timeout, what: `job ${job.name}#${id} to be ${states.join(" or ")}` }
  );
}

/** A failure whose message must never reach a log line or the stored job. */
class SecretFailure extends Data.TaggedError("SecretFailure")<{ readonly secret: string }> {
  override get message(): string {
    return `failed with ${this.secret}`;
  }
}
const SECRET = "s3cr3t-token-from-a-plugin";

const Empty = Schema.Struct({});
const Item = Schema.Struct({ n: Schema.Number });

/** Starts the handler waits for, from the first one, in milliseconds. */
const offsets = (times: readonly number[]) => times.map(time => time - (times[0] ?? 0));

/** Largest number of `times` within any window of `width` milliseconds. */
const busiestWindow = (times: readonly number[], width: number) => {
  const sorted = times.toSorted((a, b) => a - b);
  let most = 0;
  for (let i = 0, j = 0; i < sorted.length; i++) {
    while ((sorted[i] ?? 0) - (sorted[j] ?? 0) >= width) j++;
    most = Math.max(most, i - j + 1);
  }
  return most;
};

/**
 * Registers the contract's tests for a backend. Timings leave room for slow CI machines: each
 * assertion bounds what the backend must never do (run early, run too many at once), not how fast
 * it is.
 */
export function jobsContract(target: JobsContractTarget): void {
  describe(`jobs contract: ${target.name}`, () => {
    let host: TestHost;
    beforeAll(async () => {
      host = await openHost(target);
    });
    afterAll(async () => {
      await host?.close();
      await target.cleanup?.();
    });

    test("runs a job and keeps its result, through the schemas", async () => {
      const plugin = await host.plugin();
      const double = defineJob({
        name: "double",
        payload: Schema.Struct({ n: Schema.Number, at: Schema.Date }),
        result: Schema.Struct({ n: Schema.Number, at: Schema.Date }),
        handler: ({ n, at }) => Effect.succeed({ n: n * 2, at: new Date(at.getTime() + 1) }),
      });
      await plugin.run(plugin.jobs.work(double));
      const id = await plugin.run(plugin.jobs.enqueue(double, { n: 21, at: new Date(0) }));
      const info = await settled(plugin, double, id);
      expect(info.state).toBe("completed");
      expect(info.result).toEqual({ n: 42, at: new Date(1) });
    });

    test("refuses a payload its schema does not encode", async () => {
      const plugin = await host.plugin();
      const job = defineJob({ name: "typed", payload: Item, handler: () => Effect.void });
      // A plugin that bypassed the types: the backend stores nothing.
      const exit = await plugin.run(Effect.exit(plugin.jobs.enqueue(job, { n: "1" } as unknown as { n: number })));
      expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain("InvalidJobPayload");
    });

    test("retries a failing job with a growing delay", async () => {
      const plugin = await host.plugin();
      const starts: { attempt: number; at: number }[] = [];
      const flaky = defineJob({
        name: "flaky",
        payload: Empty,
        attempts: 3,
        backoff: { delay: "250 millis" },
        handler: (_, { attempt }) =>
          Effect.sync(() => starts.push({ attempt, at: performance.now() })).pipe(
            Effect.andThen(attempt < 3 ? Effect.fail(new SecretFailure({ secret: SECRET })) : Effect.void)
          ),
      });
      await plugin.run(plugin.jobs.work(flaky));
      const id = await plugin.run(plugin.jobs.enqueue(flaky, {}));
      expect((await settled(plugin, flaky, id)).state).toBe("completed");
      expect(starts.map(each => each.attempt)).toEqual([1, 2, 3]);
      const [first = 0, second = 0, third = 0] = starts.map(each => each.at);
      // Exponential: 250 ms, then 500 ms (a few ms of clock rounding allowed).
      expect(second - first).toBeGreaterThanOrEqual(240);
      expect(third - second).toBeGreaterThanOrEqual(490);
    });

    test("fails for good after the last attempt, keeping the error's type and never its text", async () => {
      const plugin = await host.plugin();
      let runs = 0;
      const doomed = defineJob({
        name: "doomed",
        payload: Empty,
        attempts: 2,
        backoff: { type: "fixed", delay: "50 millis" },
        handler: () =>
          Effect.sync(() => runs++).pipe(Effect.andThen(Effect.fail(new SecretFailure({ secret: SECRET })))),
      });
      await plugin.run(plugin.jobs.work(doomed));
      const id = await plugin.run(plugin.jobs.enqueue(doomed, {}));
      const info = await settled(plugin, doomed, id);
      expect(info).toEqual({ id, state: "failed", errorType: "SecretFailure" });
      expect(runs).toBe(2);
      expect(JSON.stringify(plugin.logs)).not.toContain(SECRET);
      expect(plugin.logs.some(line => JSON.stringify(line.data).includes("SecretFailure"))).toBe(true);
    });

    test("does not retry a failure that retryIf rejects", async () => {
      const plugin = await host.plugin();
      let runs = 0;
      const once = defineJob({
        name: "once",
        payload: Empty,
        attempts: 5,
        retryIf: (error: SecretFailure) => error.secret !== SECRET,
        handler: () =>
          Effect.sync(() => runs++).pipe(Effect.andThen(Effect.fail(new SecretFailure({ secret: SECRET })))),
      });
      await plugin.run(plugin.jobs.work(once));
      const id = await plugin.run(plugin.jobs.enqueue(once, {}));
      expect((await settled(plugin, once, id)).state).toBe("failed");
      await Bun.sleep(300);
      expect(runs).toBe(1);
    });

    test("times out an attempt", async () => {
      const plugin = await host.plugin();
      const slow = defineJob({
        name: "slow",
        payload: Empty,
        attempts: 1,
        timeout: "100 millis",
        handler: () => Effect.sleep("5 seconds"),
      });
      await plugin.run(plugin.jobs.work(slow));
      const started = performance.now();
      const id = await plugin.run(plugin.jobs.enqueue(slow, {}));
      expect(await settled(plugin, slow, id)).toEqual({ id, state: "failed", errorType: "JobTimeout" });
      expect(performance.now() - started).toBeLessThan(4_000);
    });

    test("runs a delayed job no sooner than its delay", async () => {
      const plugin = await host.plugin();
      let ranAt = 0;
      const later = defineJob({
        name: "later",
        payload: Empty,
        handler: () => Effect.sync(() => (ranAt = performance.now())),
      });
      await plugin.run(plugin.jobs.work(later));
      const enqueuedAt = performance.now();
      const id = await plugin.run(plugin.jobs.enqueue(later, {}, { delay: "600 millis" }));
      const pending = await plugin.run(plugin.jobs.get(later, id));
      expect(Option.getOrUndefined(pending)?.state).toBe("delayed");
      expect((await settled(plugin, later, id)).state).toBe("completed");
      expect(ranAt - enqueuedAt).toBeGreaterThanOrEqual(590);
    });

    test("adds a job once per idempotency key, also after it completed", async () => {
      const plugin = await host.plugin();
      let runs = 0;
      const unique = defineJob({ name: "unique", payload: Item, handler: () => Effect.sync(() => runs++) });
      const first = await plugin.run(plugin.jobs.enqueue(unique, { n: 1 }, { key: "place:42" }));
      const second = await plugin.run(plugin.jobs.enqueue(unique, { n: 2 }, { key: "place:42" }));
      expect(second).toBe(first);
      await plugin.run(plugin.jobs.work(unique));
      await settled(plugin, unique, first);
      const third = await plugin.run(plugin.jobs.enqueue(unique, { n: 3 }, { key: "place:42" }));
      expect(third).toBe(first);
      const other = await plugin.run(plugin.jobs.enqueue(unique, { n: 4 }, { key: "place:43" }));
      expect(other).not.toBe(first);
      await settled(plugin, unique, other);
      await Bun.sleep(200);
      expect(runs).toBe(2);
    });

    test("runs at most `concurrency` jobs of a queue at once", async () => {
      const plugin = await host.plugin();
      let active = 0;
      let most = 0;
      const pair = defineJob({
        name: "pair",
        payload: Item,
        concurrency: 2,
        handler: () =>
          Effect.sync(() => (most = Math.max(most, ++active))).pipe(
            Effect.andThen(Effect.sleep("150 millis")),
            Effect.ensuring(Effect.sync(() => active--))
          ),
      });
      const ids = await plugin.run(Effect.forEach([1, 2, 3, 4, 5, 6], n => plugin.jobs.enqueue(pair, { n })));
      await plugin.run(plugin.jobs.work(pair));
      await Promise.all(ids.map(id => settled(plugin, pair, id)));
      expect(most).toBe(2);
    });

    test("starts at most `limit` jobs per window of the rate limit", async () => {
      const plugin = await host.plugin();
      const starts: number[] = [];
      const limited = defineJob({
        name: "limited",
        payload: Item,
        concurrency: 10,
        rateLimit: { limit: 3, interval: "600 millis" },
        handler: () => Effect.sync(() => starts.push(performance.now())),
      });
      const ids = await plugin.run(
        Effect.forEach([1, 2, 3, 4, 5, 6, 7, 8, 9], n => plugin.jobs.enqueue(limited, { n }))
      );
      await plugin.run(plugin.jobs.work(limited));
      await Promise.all(ids.map(id => settled(plugin, limited, id)));
      expect(starts).toHaveLength(9);
      // Bursts of 3, one window apart; 50 ms covers the gap between the backend's clock and ours.
      expect(busiestWindow(starts, 550)).toBeLessThanOrEqual(3);
      expect(offsets(starts).at(-1)).toBeGreaterThanOrEqual(2 * 600 - 50);
    });

    test("enqueues a cron schedule's occurrences until it is removed", async () => {
      const plugin = await host.plugin();
      const runs: number[] = [];
      const tick = defineJob({ name: "tick", payload: Item, handler: ({ n }) => Effect.sync(() => runs.push(n)) });
      await plugin.run(plugin.jobs.work(tick));
      await plugin.run(plugin.jobs.schedule(tick, { name: "every-second", cron: "* * * * * *", payload: { n: 7 } }));
      // Scheduling again replaces the schedule, and keeps a single one.
      await plugin.run(plugin.jobs.schedule(tick, { name: "every-second", cron: "* * * * * *", payload: { n: 7 } }));
      await eventually(() => (runs.length >= 2 ? true : undefined), { timeout: 6_000, what: "two occurrences" });
      await plugin.run(plugin.jobs.unschedule(tick, "every-second"));
      await Bun.sleep(1_200);
      const after = runs.length;
      await Bun.sleep(1_500);
      expect(runs.length).toBe(after);
      expect(runs.every(n => n === 7)).toBe(true);
    });

    test("refuses a cron expression that does not parse", async () => {
      const plugin = await host.plugin();
      const job = defineJob({ name: "never", payload: Empty, handler: () => Effect.void });
      const exit = await plugin.run(
        Effect.exit(plugin.jobs.schedule(job, { name: "broken", cron: "61 * * * *", payload: {} }))
      );
      expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain("InvalidSchedule");
    });

    test("runs a flow's parent once its children completed, with their results", async () => {
      const plugin = await host.plugin();
      const order: string[] = [];
      const square = defineJob({
        name: "square",
        payload: Item,
        result: Item,
        concurrency: 3,
        handler: ({ n }) =>
          Effect.sleep(`${20 * n} millis`).pipe(
            Effect.andThen(Effect.sync(() => order.push(`square ${n}`))),
            Effect.as({ n: n * n })
          ),
      });
      const sum = defineJob({
        name: "sum",
        payload: Empty,
        result: Item,
        handler: (_, context) =>
          context.children(square).pipe(
            Effect.tap(() => Effect.sync(() => order.push("sum"))),
            Effect.map(results => ({ n: results.reduce((total, { n }) => total + n, 0) }))
          ),
      });
      await plugin.run(plugin.jobs.work(square, sum));
      const id = await plugin.run(plugin.jobs.enqueue(sum, {}, { children: [1, 2, 3].map(n => child(square, { n })) }));
      const pending = await plugin.run(plugin.jobs.get(sum, id));
      expect(Option.getOrUndefined(pending)?.state).toBeOneOf(["waiting-children", "completed"]);
      expect(await settled(plugin, sum, id)).toEqual({ id, state: "completed", result: { n: 14 } });
      expect(order.at(-1)).toBe("sum");
      expect(order).toHaveLength(4);
    });

    test("adds a flow once per idempotency key on its parent", async () => {
      const plugin = await host.plugin();
      let leaves = 0;
      const seenByRoot: number[] = [];
      const leaf = defineJob({ name: "leaf", payload: Item, handler: () => Effect.sync(() => leaves++) });
      const root = defineJob({
        name: "root",
        payload: Empty,
        handler: () => Effect.sync(() => seenByRoot.push(leaves)),
      });
      const flow = { key: "batch-1", children: [child(leaf, { n: 1 }), child(leaf, { n: 2 })] };
      const first = await plugin.run(plugin.jobs.enqueue(root, {}, flow));
      const second = await plugin.run(plugin.jobs.enqueue(root, {}, flow));
      expect(second).toBe(first);
      await plugin.run(plugin.jobs.work(leaf, root));
      await settled(plugin, root, first);
      await Bun.sleep(200);
      // The second enqueue touched neither the children nor the parent's wait for them.
      expect(leaves).toBe(2);
      expect(seenByRoot).toEqual([2]);
    });

    test("fails a flow's parent when a child fails for good, unless told to ignore it", async () => {
      const plugin = await host.plugin();
      let parentRuns = 0;
      const part = defineJob({
        name: "part",
        payload: Item,
        attempts: 1,
        handler: ({ n }) => (n === 2 ? Effect.fail(new SecretFailure({ secret: SECRET })) : Effect.void),
      });
      const whole = defineJob({
        name: "whole",
        payload: Empty,
        result: Item,
        handler: (_, context) =>
          Effect.sync(() => parentRuns++).pipe(
            Effect.andThen(context.failedChildren),
            Effect.map(failed => ({ n: failed }))
          ),
      });
      await plugin.run(plugin.jobs.work(part, whole));
      const children = [1, 2, 3].map(n => child(part, { n }));
      const strict = await plugin.run(plugin.jobs.enqueue(whole, {}, { children }));
      expect(await settled(plugin, whole, strict)).toEqual({
        id: strict,
        state: "failed",
        errorType: "ChildJobFailed",
      });
      expect(parentRuns).toBe(0);
      const lenient = await plugin.run(plugin.jobs.enqueue(whole, {}, { children, onChildFailure: "ignore" }));
      expect(await settled(plugin, whole, lenient)).toEqual({ id: lenient, state: "completed", result: { n: 1 } });
      expect(parentRuns).toBe(1);
    });

    test("keeps each plugin to its own queues", async () => {
      const owner = await host.plugin();
      const stranger = await host.plugin();
      let strangerRuns = 0;
      const shared = defineJob({ name: "shared", payload: Empty, handler: () => Effect.void });
      const sharedElsewhere = defineJob({
        name: "shared",
        payload: Empty,
        handler: () => Effect.sync(() => strangerRuns++),
      });
      const id = await owner.run(owner.jobs.enqueue(shared, {}));
      await stranger.run(stranger.jobs.work(sharedElsewhere));
      await Bun.sleep(500);
      expect(strangerRuns).toBe(0);
      expect(Option.isNone(await stranger.run(stranger.jobs.get(sharedElsewhere, id)))).toBe(true);
      expect(Option.getOrUndefined(await owner.run(owner.jobs.get(shared, id)))?.state).toBe("waiting");
    });

    test("refuses a second worker for the same job", async () => {
      const plugin = await host.plugin();
      const job = defineJob({ name: "solo", payload: Empty, handler: () => Effect.void });
      await plugin.run(plugin.jobs.work(job));
      const exit = await plugin.run(Effect.exit(plugin.jobs.work(job)));
      expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain("WorkerAlreadyRunning");
    });

    test("gives a running job back when its plugin stops, and runs it again after the restart", async () => {
      const id = testPluginId();
      const first = await host.plugin(id);
      const starts: number[] = [];
      let completions = 0;
      const long = defineJob({
        name: "long",
        payload: Empty,
        attempts: 1,
        handler: (_, { attempt }) =>
          Effect.sync(() => starts.push(attempt)).pipe(
            Effect.andThen(() => (starts.length === 1 ? Effect.sleep("1 minute") : Effect.void)),
            Effect.andThen(Effect.sync(() => completions++))
          ),
      });
      await first.run(first.jobs.work(long));
      const job = await first.run(first.jobs.enqueue(long, {}));
      await settled(first, long, job, ["active"]);
      const closing = performance.now();
      await first.close();
      // The grace period (300 ms), then the interruption: well within the manager's budget.
      expect(performance.now() - closing).toBeLessThan(3_000);
      expect(Option.getOrUndefined(await first.run(first.jobs.get(long, job)))?.state).toBe("waiting");
      const second = await host.plugin(id);
      await second.run(second.jobs.work(long));
      expect((await settled(second, long, job)).state).toBe("completed");
      // The interrupted attempt was given back: the job had a single attempt, and it still has it.
      expect(starts).toEqual([1, 1]);
      expect(completions).toBe(1);
    });

    test("lets a job finish within the grace period when its plugin stops", async () => {
      const first = await host.plugin();
      let completions = 0;
      const short = defineJob({
        name: "short",
        payload: Empty,
        handler: () => Effect.sleep("100 millis").pipe(Effect.andThen(Effect.sync(() => completions++))),
      });
      await first.run(first.jobs.work(short));
      const job = await first.run(first.jobs.enqueue(short, {}));
      await settled(first, short, job, ["active"]);
      await first.close();
      expect(completions).toBe(1);
      expect(Option.getOrUndefined(await first.run(first.jobs.get(short, job)))?.state).toBe("completed");
    });

    test("takes no new job once halted", async () => {
      const other = await openHost(target);
      try {
        const plugin = await other.plugin();
        let runs = 0;
        const idle = defineJob({ name: "idle", payload: Empty, handler: () => Effect.sync(() => runs++) });
        await plugin.run(plugin.jobs.work(idle));
        await Effect.runPromise(other.backend.halt);
        const id = await plugin.run(plugin.jobs.enqueue(idle, {}));
        await Bun.sleep(700);
        expect(runs).toBe(0);
        expect(Option.getOrUndefined(await plugin.run(plugin.jobs.get(idle, id)))?.state).toBe("waiting");
      } finally {
        await other.close();
      }
    });

    test("NTScout, reduced: a collect fans out rate-limited enrichments, then a scoring waits for all", async () => {
      const plugin = await host.plugin();
      const places = 10;
      const limit = { limit: 4, interval: Duration.millis(500) };
      const enrichStarts: number[] = [];
      let enrichEnd = 0;
      let scoredAt = 0;
      const Place = Schema.Struct({ placeId: Schema.String });
      const enrich = defineJob({
        name: "enrich",
        payload: Place,
        result: Schema.Struct({ placeId: Schema.String, rating: Schema.Number }),
        concurrency: 8,
        rateLimit: limit,
        handler: ({ placeId }) =>
          Effect.sync(() => enrichStarts.push(performance.now())).pipe(
            Effect.andThen(Effect.sleep("30 millis")),
            Effect.andThen(Effect.sync(() => (enrichEnd = performance.now()))),
            Effect.as({ placeId, rating: Number(placeId.slice(6)) % 5 })
          ),
      });
      const score = defineJob({
        name: "score",
        payload: Schema.Struct({ area: Schema.String }),
        result: Schema.Struct({ places: Schema.Number, best: Schema.String }),
        handler: (_, context) =>
          context.children(enrich).pipe(
            Effect.tap(() => Effect.sync(() => (scoredAt = performance.now()))),
            Effect.map(results => ({
              places: results.length,
              best:
                results.toSorted((a, b) => b.rating - a.rating || a.placeId.localeCompare(b.placeId))[0]?.placeId ?? "",
            }))
          ),
      });
      const collect = defineJob({
        name: "collect",
        payload: Schema.Struct({ area: Schema.String }),
        result: Schema.Struct({ scoring: Schema.String }),
        handler: ({ area }, context) =>
          context.jobs
            .enqueue(
              score,
              { area },
              {
                key: `score:${area}`,
                children: Array.from({ length: places }, (_, i) => child(enrich, { placeId: `place-${i}` })),
              }
            )
            .pipe(Effect.map(scoring => ({ scoring }))),
      });
      await plugin.run(plugin.jobs.work(collect, enrich, score));
      const collected = await plugin.run(plugin.jobs.enqueue(collect, { area: "reunion" }));
      const info = await settled(plugin, collect, collected);
      const scoring = info.result?.scoring ?? "";
      expect(await settled(plugin, score, scoring, ["completed", "failed"], 15_000)).toEqual({
        id: scoring,
        state: "completed",
        result: { places, best: "place-4" },
      });
      expect(enrichStarts).toHaveLength(places);
      expect(busiestWindow(enrichStarts, 450)).toBeLessThanOrEqual(limit.limit);
      // 10 places at 4 per 500 ms: three windows, so at least two intervals between first and last.
      expect(offsets(enrichStarts).at(-1)).toBeGreaterThanOrEqual(2 * 500 - 50);
      expect(scoredAt).toBeGreaterThanOrEqual(enrichEnd);
    });
  });
}

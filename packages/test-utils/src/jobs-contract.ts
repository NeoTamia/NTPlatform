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
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import { freezableProxy } from "./freezable-proxy";
import { CRASH_JOB } from "./jobs-contract-host";

/** Settings every backend accepts, shortened for tests. */
export interface ContractBackendOptions {
  /** How long running jobs get when their plugin stops. */
  readonly gracePeriod: Duration.Input;
  /** How long a job taken by a host stays its own without a renewal. */
  readonly lease: Duration.Input;
  /** A local port to reach the backend's server through, instead of its own (a proxy). */
  readonly through?: number;
}

export interface JobsContractTarget {
  readonly name: string;
  /** Opens a backend until the scope closes. Several may be open at once, as several hosts. */
  readonly make: (options: ContractBackendOptions) => Effect.Effect<JobsBackend, never, Scope.Scope>;
  /** Runs once after the suite, for instance to delete what the tests stored. */
  readonly cleanup?: () => Promise<void>;
  /**
   * Takes the running job's lease from its holder, as a host whose lease expired loses it to
   * another one: the backend's storage then lets any worker take the job, and the holder's
   * renewals and outcome no longer count.
   */
  readonly expireLease: (plugin: string, job: string, id: string) => Promise<void>;
  /** The backend's server, which a proxy may stand in front of (see `through`). */
  readonly upstream: { readonly hostname: string; readonly port: number };
  /** Absolute path of a script that calls `runCrashHost` with this backend (`jobs-contract-host`). */
  readonly crashHost: string;
  /**
   * Lease of the host that finishes after losing its lease. Long by default, so that it does not
   * notice the loss before it finishes. BullMQ throttles the stall checks of every worker of a
   * queue with the last one's interval: it needs the usual lease there, or the takeover waits.
   */
  readonly holderLease?: Duration.Input;
  /** Environment the crash host needs on top of the test's (the key prefix of this run...). */
  readonly crashHostEnv?: Readonly<Record<string, string>>;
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

/** A job on the shared quota `quota`, at `limit` starts a second. */
const onQuota = (name: string, limit: number) =>
  defineJob({
    name,
    payload: Empty,
    rateLimit: { limit, interval: "1 second", key: "quota" },
    handler: () => Effect.void,
  });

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

    test("reports a retried job that waits for its backoff as delayed", async () => {
      const plugin = await host.plugin();
      let runs = 0;
      const again = defineJob({
        name: "again",
        payload: Empty,
        attempts: 2,
        backoff: { type: "fixed", delay: "2 seconds" },
        handler: () =>
          Effect.sync(() => ++runs).pipe(
            Effect.flatMap(run => (run === 1 ? Effect.fail(new SecretFailure({ secret: SECRET })) : Effect.void))
          ),
      });
      await plugin.run(plugin.jobs.work(again));
      const id = await plugin.run(plugin.jobs.enqueue(again, {}));
      // Between the two attempts, for the 2 seconds of the backoff.
      expect((await settled(plugin, again, id, ["delayed"], 5_000)).state).toBe("delayed");
      expect(runs).toBe(1);
      expect((await settled(plugin, again, id)).state).toBe("completed");
      expect(runs).toBe(2);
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
      // Bursts of 3, one window apart; 100 ms covers the gap between the backend's clock and ours.
      expect(busiestWindow(starts, 500)).toBeLessThanOrEqual(3);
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

    test("counts an attempt its handler interrupted itself, and retries it after the backoff", async () => {
      const plugin = await host.plugin();
      const starts: number[] = [];
      const quitter = defineJob({
        name: "quitter",
        payload: Empty,
        attempts: 3,
        backoff: { type: "fixed", delay: "150 millis" },
        handler: () => Effect.sync(() => starts.push(performance.now())).pipe(Effect.andThen(Effect.interrupt)),
      });
      await plugin.run(plugin.jobs.work(quitter));
      const id = await plugin.run(plugin.jobs.enqueue(quitter, {}));
      expect(await settled(plugin, quitter, id)).toEqual({ id, state: "failed", errorType: "JobInterrupted" });
      await Bun.sleep(500);
      // Three attempts, each after the backoff: never given back for free.
      expect(starts).toHaveLength(3);
      expect((starts[1] ?? 0) - (starts[0] ?? 0)).toBeGreaterThanOrEqual(140);
    });

    test("caps an exponential backoff at maxDelay", async () => {
      const plugin = await host.plugin();
      const starts: number[] = [];
      const capped = defineJob({
        name: "capped",
        payload: Empty,
        attempts: 4,
        backoff: { delay: "100 millis", maxDelay: "150 millis" },
        handler: (_, { attempt }) =>
          Effect.sync(() => starts.push(performance.now())).pipe(
            Effect.andThen(attempt < 4 ? Effect.fail(new SecretFailure({ secret: SECRET })) : Effect.void)
          ),
      });
      await plugin.run(plugin.jobs.work(capped));
      const id = await plugin.run(plugin.jobs.enqueue(capped, {}));
      expect((await settled(plugin, capped, id)).state).toBe("completed");
      const gaps = starts.slice(1).map((at, index) => at - (starts[index] ?? 0));
      expect(gaps).toHaveLength(3);
      expect(gaps[1]).toBeGreaterThanOrEqual(140);
      // Uncapped, the third wait would be 400 ms.
      expect(gaps[2]).toBeLessThan(350);
    });

    test("cancels the siblings that have not started when a child fails its parent", async () => {
      const plugin = await host.plugin();
      let runs = 0;
      const step = defineJob({
        name: "step",
        payload: Item,
        attempts: 1,
        handler: () =>
          Effect.sync(() => ++runs).pipe(
            Effect.flatMap(run => (run === 1 ? Effect.fail(new SecretFailure({ secret: SECRET })) : Effect.void)),
            Effect.andThen(Effect.sleep("50 millis"))
          ),
      });
      const pipeline = defineJob({ name: "pipeline", payload: Empty, handler: () => Effect.void });
      await plugin.run(plugin.jobs.work(step, pipeline));
      const id = await plugin.run(
        plugin.jobs.enqueue(
          pipeline,
          {},
          { key: "run-1", children: [1, 2, 3, 4, 5, 6, 7, 8].map(n => child(step, { n })) }
        )
      );
      expect(await settled(plugin, pipeline, id)).toEqual({ id, state: "failed", errorType: "ChildJobFailed" });
      await Bun.sleep(1_000);
      // The failing child, and at most one sibling taken before the parent failed: not all eight.
      expect(runs).toBeLessThanOrEqual(2);
    });

    test("refuses workers that give one shared rate limit two settings", async () => {
      const plugin = await host.plugin();
      const together = await plugin.run(Effect.exit(plugin.jobs.work(onQuota("one", 3), onQuota("two", 5))));
      expect(Exit.isFailure(together) && JSON.stringify(together.cause)).toContain("RateLimitMismatch");
      await plugin.run(plugin.jobs.work(onQuota("three", 3)));
      const later = await plugin.run(Effect.exit(plugin.jobs.work(onQuota("four", 4))));
      expect(Exit.isFailure(later) && JSON.stringify(later.cause)).toContain("RateLimitMismatch");
    });

    test("shares a keyed rate limit between queues", async () => {
      const plugin = await host.plugin();
      const starts: number[] = [];
      const quota = { limit: 3, interval: "600 millis", key: "google-places" } as const;
      const details = defineJob({
        name: "details",
        payload: Item,
        concurrency: 10,
        rateLimit: quota,
        handler: () => Effect.sync(() => starts.push(performance.now())),
      });
      const photos = defineJob({
        name: "photos",
        payload: Item,
        concurrency: 10,
        rateLimit: quota,
        handler: () => Effect.sync(() => starts.push(performance.now())),
      });
      const ids = await plugin.run(
        Effect.all([
          Effect.forEach([1, 2, 3, 4], n => plugin.jobs.enqueue(details, { n })),
          Effect.forEach([1, 2, 3, 4], n => plugin.jobs.enqueue(photos, { n })),
        ])
      );
      await plugin.run(plugin.jobs.work(details, photos));
      await Promise.all([
        ...ids[0].map(id => settled(plugin, details, id)),
        ...ids[1].map(id => settled(plugin, photos, id)),
      ]);
      expect(starts).toHaveLength(8);
      expect(busiestWindow(starts, 500)).toBeLessThanOrEqual(3);
    });

    test("shares a queue's own rate limit with the jobs whose key is that queue's name", async () => {
      const plugin = await host.plugin();
      const starts: number[] = [];
      const fetch = defineJob({
        name: "fetch",
        payload: Item,
        concurrency: 10,
        rateLimit: { limit: 3, interval: "600 millis" },
        handler: () => Effect.sync(() => starts.push(performance.now())),
      });
      const fetchBulk = defineJob({
        name: "fetch-bulk",
        payload: Item,
        concurrency: 10,
        rateLimit: { limit: 3, interval: "600 millis", key: "fetch" },
        handler: () => Effect.sync(() => starts.push(performance.now())),
      });
      const ids = await plugin.run(
        Effect.all([
          Effect.forEach([1, 2, 3, 4], n => plugin.jobs.enqueue(fetch, { n })),
          Effect.forEach([1, 2, 3, 4], n => plugin.jobs.enqueue(fetchBulk, { n })),
        ])
      );
      await plugin.run(plugin.jobs.work(fetch, fetchBulk));
      await Promise.all([
        ...ids[0].map(id => settled(plugin, fetch, id)),
        ...ids[1].map(id => settled(plugin, fetchBulk, id)),
      ]);
      expect(starts).toHaveLength(8);
      expect(busiestWindow(starts, 500)).toBeLessThanOrEqual(3);
    });

    describe("several hosts", () => {
      test("share a queue's rate limit", async () => {
        const hosts = await Promise.all([openHost(target), openHost(target), openHost(target)]);
        try {
          const id = testPluginId();
          const plugins = await Promise.all(hosts.map(each => each.plugin(id)));
          const starts: number[] = [];
          const limited = defineJob({
            name: "limited",
            payload: Item,
            concurrency: 10,
            rateLimit: { limit: 3, interval: "600 millis" },
            handler: () => Effect.sync(() => starts.push(performance.now())),
          });
          const [first] = plugins;
          if (!first) throw new Error("no host");
          const ids = await first.run(
            Effect.forEach([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], n => first.jobs.enqueue(limited, { n }))
          );
          // Every host starts at once: their first claims race for the same window.
          await Promise.all(plugins.map(plugin => plugin.run(plugin.jobs.work(limited))));
          await Promise.all(ids.map(each => settled(first, limited, each)));
          expect(starts).toHaveLength(12);
          expect(busiestWindow(starts, 500)).toBeLessThanOrEqual(3);
        } finally {
          await Promise.all(hosts.map(each => each.close()));
        }
      }, 30_000);

      test("enqueue each occurrence of a cron schedule once", async () => {
        const hosts = await Promise.all([openHost(target), openHost(target), openHost(target)]);
        try {
          const id = testPluginId();
          const plugins = await Promise.all(hosts.map(each => each.plugin(id)));
          const runs: number[] = [];
          const tick = defineJob({
            name: "tick",
            payload: Item,
            handler: () => Effect.sync(() => runs.push(performance.now())),
          });
          await Promise.all(
            plugins.map(plugin =>
              plugin.run(
                plugin.jobs
                  .work(tick)
                  .pipe(
                    Effect.andThen(
                      plugin.jobs.schedule(tick, { name: "each-second", cron: "* * * * * *", payload: { n: 1 } })
                    )
                  )
              )
            )
          );
          const started = performance.now();
          await Bun.sleep(3_500);
          const [first] = plugins;
          await first?.run(first.jobs.unschedule(tick, "each-second"));
          const elapsed = (performance.now() - started) / 1_000;
          expect(runs.length).toBeGreaterThanOrEqual(2);
          expect(runs.length).toBeLessThanOrEqual(Math.ceil(elapsed) + 1);
          // One run per second: no occurrence ran twice.
          const sorted = runs.toSorted((a, b) => a - b);
          expect(sorted.slice(1).every((at, index) => at - (sorted[index] ?? 0) > 500)).toBe(true);
        } finally {
          await Promise.all(hosts.map(each => each.close()));
        }
      }, 30_000);

      test("interrupt a handler whose lease another host took, and keep that host's outcome", async () => {
        const holder = await openHost(target);
        const taker = await openHost(target);
        try {
          const id = testPluginId();
          const [a, b] = await Promise.all([holder.plugin(id), taker.plugin(id)]);
          const events: string[] = [];
          let interruptedAt = 0;
          const held = defineJob({
            name: "held",
            payload: Empty,
            result: Schema.String,
            handler: () =>
              Effect.sync(() => events.push("a start")).pipe(
                Effect.andThen(Effect.never),
                Effect.onInterrupt(() => Effect.sync(() => (interruptedAt = performance.now())))
              ),
          });
          const takenOver = defineJob({
            name: "held",
            payload: Empty,
            result: Schema.String,
            handler: () => Effect.sync(() => events.push("b start")).pipe(Effect.as("b")),
          });
          await a.run(a.jobs.work(held));
          const job = await a.run(a.jobs.enqueue(held, {}));
          await eventually(() => (events.includes("a start") ? true : undefined), { what: "the holder to start" });
          const expiredAt = performance.now();
          await target.expireLease(id, "held", job);
          await b.run(b.jobs.work(takenOver));
          expect(await settled(b, takenOver, job)).toEqual({ id: job, state: "completed", result: "b" });
          await eventually(() => (interruptedAt > 0 ? true : undefined), { what: "the holder's interruption" });
          // Within a renewal (a third, or a quarter, of the 2-second lease), plus room for slow
          // machines.
          expect(interruptedAt - expiredAt).toBeLessThan(2_000);
          // Noticed at a renewal the backend refused, before the holder's own lease ran out.
          const lost = a.logs.find(line => line.message === "job lease lost");
          expect((lost?.data as { reason?: string } | undefined)?.reason).toBe("refused");
        } finally {
          await Promise.all([holder.close(), taker.close()]);
        }
      }, 30_000);

      test("interrupt the handler of a host cut from the backend before another host takes its job", async () => {
        const proxy = freezableProxy(target.upstream);
        const holder = await openHost(target, { through: proxy.port });
        const taker = await openHost(target);
        try {
          const id = testPluginId();
          const [a, b] = await Promise.all([holder.plugin(id), taker.plugin(id)]);
          let interruptedAt = 0;
          let takenAt = 0;
          const cut = defineJob({
            name: "cut",
            payload: Empty,
            handler: () =>
              Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(() => (interruptedAt = performance.now())))),
          });
          const takeOver = defineJob({
            name: "cut",
            payload: Empty,
            handler: () => Effect.sync(() => (takenAt = performance.now())),
          });
          await a.run(a.jobs.work(cut));
          const job = await a.run(a.jobs.enqueue(cut, {}));
          await settled(a, cut, job, ["active"]);
          // The holder's connections stay open, and nothing goes through them any more.
          proxy.freeze();
          const frozenAt = performance.now();
          await b.run(b.jobs.work(takeOver));
          expect((await settled(b, takeOver, job, ["completed", "failed"], 20_000)).state).toBe("completed");
          // Interrupted by its own clock before the lease ended. The last renewal was within a period
          // (a third of the 2-second lease at most) before the freeze, so the lease ended no sooner
          // than 1333 ms after it: never two handlers at once.
          expect(interruptedAt).toBeGreaterThan(0);
          expect(interruptedAt - frozenAt).toBeLessThan(1_300);
          expect(interruptedAt).toBeLessThan(takenAt);
          const lost = a.logs.find(line => line.message === "job lease lost");
          expect((lost?.data as { reason?: string } | undefined)?.reason).toBe("expired");
        } finally {
          proxy.thaw();
          await Promise.all([holder.close(), taker.close()]);
          proxy.stop();
        }
      }, 30_000);

      test.each(["finishes", "fails"] as const)(
        "drop the outcome of a holder that %s after losing its lease",
        async outcome => {
          // A long lease: the holder renews it rarely, and finishes before it notices the loss.
          const holder = await openHost(target, { lease: target.holderLease ?? "30 seconds" });
          const taker = await openHost(target);
          try {
            const id = testPluginId();
            const [a, b] = await Promise.all([holder.plugin(id), taker.plugin(id)]);
            let takerStarted = false;
            const { promise: takerGate, resolve: release } = Promise.withResolvers<void>();
            const { promise: holderGate, resolve: releaseHolder } = Promise.withResolvers<void>();
            let holderRuns = 0;
            const late = defineJob({
              name: "late",
              payload: Empty,
              result: Schema.String,
              attempts: 1,
              handler: () =>
                Effect.promise(() => holderGate).pipe(
                  // Taken back by the holder's own worker before it closes: held until the close.
                  Effect.andThen(() => (++holderRuns > 1 ? Effect.never : Effect.void)),
                  Effect.andThen(
                    outcome === "fails" ? Effect.fail(new SecretFailure({ secret: SECRET })) : Effect.succeed("a")
                  )
                ),
            });
            const current = defineJob({
              name: "late",
              payload: Empty,
              result: Schema.String,
              handler: () =>
                Effect.sync(() => (takerStarted = true)).pipe(
                  Effect.andThen(Effect.promise(() => takerGate)),
                  Effect.as("b")
                ),
            });
            await a.run(a.jobs.work(late));
            const job = await a.run(a.jobs.enqueue(late, {}));
            await settled(a, late, job, ["active"]);
            await target.expireLease(id, "late", job);
            if (outcome === "fails") {
              // Failing at once, before its next renewal tells it: only the outcome shows the loss.
              releaseHolder();
              await eventually(() => (a.logs.some(line => line.message === "job lease lost") ? true : undefined), {
                what: "the holder to see the loss",
              });
              // Its worker, free again, takes the job back: closing it gives the job to the taker.
              await a.close();
            }
            await b.run(b.jobs.work(current));
            await eventually(() => (takerStarted ? true : undefined), { timeout: 15_000, what: "the taker to start" });
            // The holder finishes now, the taker still runs: the holder's outcome must not count.
            releaseHolder();
            await Bun.sleep(300);
            const meanwhile = Option.getOrUndefined(await b.run(b.jobs.get(current, job)));
            expect(meanwhile?.state).toBe("active");
            release();
            expect(await settled(b, current, job)).toEqual({ id: job, state: "completed", result: "b" });
            // The holder says it lost the job, never that its attempt failed (for good, or at all).
            const lost = a.logs.find(line => line.message === "job lease lost");
            expect((lost?.data as { reason?: string } | undefined)?.reason).toBe("refused");
            expect(a.logs.some(line => line.message === "job attempt failed")).toBe(false);
          } finally {
            await Promise.all([holder.close(), taker.close()]);
          }
        },
        30_000
      );

      test("take back the job of a host killed while it ran, once its lease expired", async () => {
        const work = await mkdtemp(join(tmpdir(), "ntplatform-jobs-crash-"));
        try {
          const plugin = await host.plugin();
          const out = join(work, "crash.log");
          let parentAttempt = 0;
          const crash = defineJob({
            name: CRASH_JOB,
            payload: Empty,
            handler: (_, { attempt }) => Effect.sync(() => (parentAttempt = attempt)),
          });
          const job = await plugin.run(plugin.jobs.enqueue(crash, {}));
          const crashHost = Bun.spawn(["bun", target.crashHost], {
            env: { ...process.env, ...target.crashHostEnv, CONTRACT_PLUGIN: plugin.id, CONTRACT_OUT: out },
            stdout: "ignore",
            stderr: "ignore",
          });
          await eventually(
            async () => ((await readFile(out, "utf8").catch(() => "")).includes("start 1") ? true : undefined),
            {
              timeout: 15_000,
              what: "the child host to start the job",
            }
          );
          crashHost.kill("SIGKILL");
          await crashHost.exited;
          const killedAt = performance.now();
          await plugin.run(plugin.jobs.work(crash));
          expect((await settled(plugin, crash, job, ["completed", "failed"], 20_000)).state).toBe("completed");
          // Not before the child's lease (2 seconds) expired, and its lost attempt was given back.
          expect(performance.now() - killedAt).toBeGreaterThanOrEqual(1_000);
          expect(parentAttempt).toBe(1);
        } finally {
          await rm(work, { recursive: true, force: true });
        }
      }, 40_000);
    });

    test("NTScout, reduced: a collect fans out rate-limited enrichments, then a scoring waits for all", async () => {
      const plugin = await host.plugin();
      const places = 10;
      const limit = { limit: 4, interval: Duration.millis(500) };
      const enrichStarts: number[] = [];
      let enrichEnd = 0;
      let scoredAt = 0;
      const Place = Schema.Struct({ placeId: Schema.String });
      // A slow runner can start handlers after their claim. The first batch is delayed explicitly,
      // and the assertions below leave 250 ms for that scheduling delay, not for an early claim.
      const enrich = defineJob({
        name: "enrich",
        payload: Place,
        result: Schema.Struct({ placeId: Schema.String, rating: Schema.Number }),
        concurrency: 8,
        rateLimit: limit,
        handler: ({ placeId }) =>
          Effect.sleep(Number(placeId.slice(6)) < 4 ? "200 millis" : "0 millis").pipe(
            Effect.andThen(Effect.sync(() => enrichStarts.push(performance.now()))),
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
      expect(busiestWindow(enrichStarts, 250)).toBeLessThanOrEqual(limit.limit);
      // 10 places at 4 per 500 ms: three windows, with the same scheduling margin on the total span.
      expect(offsets(enrichStarts).at(-1)).toBeGreaterThanOrEqual(2 * 500 - 250);
      expect(scoredAt).toBeGreaterThanOrEqual(enrichEnd);
    });
  });
}

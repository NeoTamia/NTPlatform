/**
 * The jobs port on PostgreSQL alone, with Drizzle: no Redis, no other driver than the host's.
 *
 * Workers take jobs with `FOR UPDATE SKIP LOCKED`, so that hosts never take the same job, and hold
 * them with a lease they renew while the handler runs. A host that dies leaves its jobs to the
 * others once the lease expires (a stall); a host that stops gives them back at once. Finishing or
 * giving back an attempt is fenced by the token of the lease: a host that lost a job can no longer
 * change it.
 *
 * Rate limits keep their window in `rate_limits`, locked during the claim: every host and worker shares
 * it. Flows keep, on the parent, the count of its children still pending; the last child to finish
 * makes it ready. Cron schedules live in `schedules`; any host working the plugin enqueues the due
 * ones, once each thanks to their key.
 *
 * Workers wake at once when a job of their queue becomes ready, on any host: the backend sends a
 * `NOTIFY` on the `ntplatform_jobs` channel, which every backend `LISTEN`s to. They also wake for
 * the next delayed job of the queue, and poll every `pollInterval` in case a notification was
 * missed (the listening connection was down). At rest, each worker therefore runs two short
 * indexed queries per `pollInterval` (the claim, and the next due job), plus the lease and stall
 * checks while it holds jobs.
 *
 * A host that cannot renew a lease (the database does not answer) interrupts the handler at half of
 * the lease, by its own clock, before another host may take the job. A host that finds its lease
 * taken (it was stuck past it) interrupts the handler at its next renewal: until then both run.
 * Keep handlers idempotent, and the lease well above the longest pause a host's event loop may
 * take.
 *
 * @module
 */
import { errorType, expiredLeaseKeys, leaseExpiryIntervalMs } from "@neotamia/ntplatform-core";
import { Plugin, type Logger } from "@neotamia/ntplatform-sdk";
import {
  InvalidJobResult,
  InvalidSchedule,
  JobsUnavailable,
  WorkerAlreadyRunning,
  backoffDelay,
  checkRateLimits,
  decodeResult,
  encodeFlow,
  encodePayload,
  isJobName,
  type AnyJob,
  type ChildJobFailed,
  type FlowFailed,
  type JobInterrupted,
  type EncodedFlowNode,
  type JobClient,
  type JobContext,
  type JobDefinition,
  type JobInfo,
  type JobServices,
  type JobStalled,
  type JobsBackend,
  type JobState,
  type Json,
} from "@neotamia/ntplatform-sdk/jobs";
import { and, count, eq, inArray, lt, lte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { Cause, Context, Cron, Duration, Effect, Exit, Fiber, Option, Result, Schedule, type Scope } from "effect";
import postgres from "postgres";
import { jobs, rateLimits, schedules } from "./schema";

export interface PostgresJobsOptions {
  readonly databaseUrl: string;
  /** Connections of the backend's pool, shared by every plugin. Defaults to 5. */
  readonly max?: number;
  /** How often an idle worker looks at its queue. Defaults to 1 second. */
  readonly pollInterval?: Duration.Input;
  /** How long a job taken by a host stays its own without a renewal. Defaults to 30 seconds. */
  readonly lease?: Duration.Input;
  /**
   * How long running jobs get to finish when their plugin stops, before they are interrupted and
   * given back. Keep it under the manager's `disableTimeout`. Defaults to 5 seconds.
   */
  readonly gracePeriod?: Duration.Input;
  /** Stalls a job survives (taken again); the next one fails it with `JobStalled`. Defaults to 1. */
  readonly maxStalls?: number;
  /**
   * How long finished jobs (and their idempotency keys) are kept. One host at a time deletes the
   * older ones every minute, by batches of finished root jobs whose descendants are all terminal: a
   * root's flow goes with it, in the same statement (`on delete cascade`), however many descendants
   * it has. Defaults to 1 day.
   */
  readonly retention?: Duration.Input;
}

type Db = ReturnType<typeof drizzle>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Queryable = Db | Tx;

/** A job this host took. */
interface Claimed {
  readonly id: number;
  readonly payload: unknown;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly backoffType: string;
  readonly backoffMs: number;
  readonly maxBackoffMs: number;
  readonly lockToken: string;
}

/** What a stored job needs from its definition. */
interface StoredSettings {
  readonly maxAttempts: number;
  readonly backoffType: "exponential" | "fixed";
  readonly backoffMs: number;
  readonly maxBackoffMs: number;
}

const storedSettings = (job: AnyJob): StoredSettings => ({
  maxAttempts: job.settings.attempts,
  backoffType: job.settings.backoff.type,
  backoffMs: Duration.toMillis(job.settings.backoff.delay),
  maxBackoffMs: Duration.toMillis(job.settings.backoff.maxDelay),
});

/** Wakes a sleeping loop, or its next sleep when it is not sleeping. */
interface Signal {
  readonly notify: () => void;
  readonly wait: (millis: number) => Effect.Effect<void>;
}

function makeSignal(): Signal {
  let pending = false;
  let wake: (() => void) | undefined;
  return {
    notify: () => {
      if (wake) wake();
      else pending = true;
    },
    wait: millis =>
      Effect.callback<void>(resume => {
        if (pending) {
          pending = false;
          resume(Effect.void);
          return;
        }
        const done = () => {
          clearTimeout(timer);
          wake = undefined;
          resume(Effect.void);
        };
        const timer = setTimeout(done, Math.max(0, millis));
        wake = done;
        return Effect.sync(() => {
          clearTimeout(timer);
          wake = undefined;
        });
      }),
  };
}

/** How long recording the outcome of an attempt may take, in milliseconds. */
const RECORD_TIMEOUT_MS = 5_000;

/** Shortest pause of an idle worker, in milliseconds. */
const MIN_WAIT_MS = 10;

/** Error types the backend records itself, as `errorType` reads its own errors. */
const CHILD_FAILED: ChildJobFailed["_tag"] = "ChildJobFailed";
const STALLED: JobStalled["_tag"] = "JobStalled";
const INTERRUPTED: JobInterrupted["_tag"] = "JobInterrupted";
const FLOW_FAILED: FlowFailed["_tag"] = "FlowFailed";

/** Channel of the notifications that wake the workers of every host. */
const CHANNEL = "ntplatform_jobs";

/** Finished jobs deleted per statement by the retention. */
const RETENTION_BATCH = 1_000;

/** Transaction-level advisory lock of the retention: one host deletes at a time. */
export const JOBS_RETENTION_LOCK = Bun.hash.crc32("ntplatform_jobs:retention") | 0;

/** `now()` plus a number of milliseconds, in SQL. */
const nowPlus = (millis: number) => sql`now() + ${millis}::double precision * interval '1 millisecond'`;

/** Logs a loop's failure by its type and waits before the loop goes on. */
const recover = (log: Logger, event: string, fields: Record<string, unknown>, pause: number) =>
  Effect.catchCause((cause: Cause.Cause<unknown>) =>
    Effect.sync(() => log.error(event, { ...fields, errorType: errorType(Cause.squash(cause)) })).pipe(
      Effect.andThen(Effect.sleep(Duration.millis(pause)))
    )
  );

/** Inserts a job, or finds the one that has its key. */
async function insertJob(
  tx: Queryable,
  values: {
    readonly plugin: string;
    readonly queue: string;
    readonly key: string | undefined;
    readonly payload: Json;
    readonly settings: StoredSettings;
    readonly delayMs?: number;
    readonly parentId?: number;
    readonly children?: number;
    readonly onChildFailure?: "fail" | "ignore";
  }
): Promise<{ readonly id: number; readonly inserted: boolean }> {
  for (let tries = 0; ; tries++) {
    // oxlint-disable-next-line no-await-in-loop -- a retry, only when the key's job vanished.
    const [row] = await tx
      .insert(jobs)
      .values({
        plugin: values.plugin,
        queue: values.queue,
        key: values.key ?? null,
        state: values.children ? "waiting-children" : "waiting",
        payload: values.payload,
        ...values.settings,
        runAt: nowPlus(values.delayMs ?? 0),
        parentId: values.parentId ?? null,
        pendingChildren: values.children ?? 0,
        onChildFailure: values.onChildFailure ?? "fail",
      })
      .onConflictDoNothing({
        target: [jobs.plugin, jobs.queue, jobs.key],
        where: sql`${jobs.key} is not null`,
      })
      .returning({ id: jobs.id });
    if (row) return { id: row.id, inserted: true };
    // oxlint-disable-next-line no-await-in-loop -- same.
    const [existing] = await tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.plugin, values.plugin), eq(jobs.queue, values.queue), eq(jobs.key, values.key ?? "")));
    if (existing) return { id: existing.id, inserted: false };
    // The job with this key was deleted in between (retention): insert again.
    if (tries > 3) throw new Error("the job with this key keeps disappearing");
  }
}

/** Inserts a flow, children after their parent; a node found by its key keeps its own children. */
async function insertFlow(
  tx: Tx,
  plugin: string,
  node: EncodedFlowNode,
  parentId: number | undefined,
  queuesTouched: Set<string>
): Promise<{ readonly id: number; readonly inserted: boolean }> {
  const added = await insertJob(tx, {
    plugin,
    queue: node.job.name,
    key: node.key,
    payload: node.payload,
    settings: storedSettings(node.job),
    ...(parentId === undefined ? {} : { parentId }),
    children: node.children.length,
    onChildFailure: node.onChildFailure,
  });
  if (!added.inserted) return added;
  queuesTouched.add(node.job.name);
  let existing = 0;
  for (const each of node.children) {
    // oxlint-disable-next-line no-await-in-loop -- one transaction, one connection: in order.
    const result = await insertFlow(tx, plugin, each, added.id, queuesTouched);
    if (!result.inserted) existing++;
  }
  // A child that already existed belongs to another job: the parent does not wait for it.
  if (existing > 0) await childrenDone(tx, plugin, added.id, existing, new Set());
  return added;
}

/**
 * Counts `done` children of the parent as finished; the parent becomes ready with the last one.
 * The queues of parents made ready are added to `ready`.
 */
async function childrenDone(tx: Queryable, plugin: string, parentId: number, done: number, ready: Set<string>) {
  const [parent] = await tx
    .update(jobs)
    .set({
      pendingChildren: sql`${jobs.pendingChildren} - ${done}`,
      state: sql`case when ${jobs.pendingChildren} - ${done} <= 0 then 'waiting' else ${jobs.state} end`,
    })
    .where(and(eq(jobs.id, parentId), eq(jobs.plugin, plugin), eq(jobs.state, "waiting-children")))
    .returning({ queue: jobs.queue, state: jobs.state });
  if (parent?.state === "waiting") ready.add(parent.queue);
}

/**
 * Fails a job for good, and tells its parent: the parent fails too (`ChildJobFailed`), or counts
 * the child as done, as the parent's `on_child_failure` says. With a token, only that lease's
 * attempt is failed.
 */
async function failForGood(
  tx: Tx,
  plugin: string,
  id: number,
  type: string,
  token: string | undefined,
  ready: Set<string>
): Promise<boolean> {
  const [failed] = await tx
    .update(jobs)
    .set({ state: "failed", errorType: type, finishedAt: sql`now()`, lockToken: null, lockedUntil: null })
    .where(and(eq(jobs.id, id), eq(jobs.plugin, plugin), token === undefined ? undefined : eq(jobs.lockToken, token)))
    .returning({ parentId: jobs.parentId });
  if (!failed) return false;
  // A parent that fails takes down what of its flow has not started yet.
  if (type === CHILD_FAILED) await cancelDescendants(tx, plugin, id);
  if (failed.parentId === null) return true;
  const [parent] = await tx
    .select({ onChildFailure: jobs.onChildFailure, state: jobs.state })
    .from(jobs)
    .where(eq(jobs.id, failed.parentId))
    .for("update");
  if (parent?.state !== "waiting-children") return true;
  if (parent.onChildFailure === "ignore") await childrenDone(tx, plugin, failed.parentId, 1, ready);
  else await failForGood(tx, plugin, failed.parentId, CHILD_FAILED, undefined, ready);
  return true;
}

/** Fails with `FlowFailed` the descendants of a job that have not started. */
async function cancelDescendants(tx: Tx, plugin: string, id: number): Promise<void> {
  await tx.execute(sql`
    with recursive tree as (
      select ${jobs.id} as id from ${jobs} where ${jobs.parentId} = ${id} and ${jobs.plugin} = ${plugin}
      union all
      select child.id from ${jobs} as child join tree on child.parent_id = tree.id
    )
    update ${jobs} set state = 'failed', error_type = ${FLOW_FAILED}, finished_at = now()
    where ${jobs.id} in (select id from tree) and ${jobs.state} in ('waiting', 'waiting-children')`);
}

/** The schedule's cron, or {@link InvalidSchedule}. */
function parseSchedule(job: AnyJob, name: string, cron: string, timezone: string) {
  const parsed = Cron.parse(cron, timezone);
  return Result.isSuccess(parsed) && isJobName(name)
    ? Effect.succeed(parsed.success)
    : Effect.fail(new InvalidSchedule({ job: job.name, schedule: name }));
}

const signalKey = (plugin: string, queue: string) => `${plugin}\u0000${queue}`;

const query = <A>(operation: JobsUnavailable["operation"], run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: cause => new JobsUnavailable({ operation, cause }) });

/**
 * A query that records how an attempt ended. It runs uninterruptibly, so that a shutdown never
 * cuts it, and gives up waiting after `RECORD_TIMEOUT_MS`: the job is then left to its lease.
 */
const record = <A>(run: () => Promise<A>) =>
  query("work", () =>
    Promise.race([
      run(),
      Bun.sleep(RECORD_TIMEOUT_MS).then(() => Promise.reject(new Error("the outcome was not recorded in time"))),
    ])
  );

/**
 * The backend, open until the scope closes. Run {@link runJobsMigrations} first. Its pool opens
 * lazily, on the first query.
 */
export const makePostgresJobs = (options: PostgresJobsOptions): Effect.Effect<JobsBackend, never, Scope.Scope> =>
  Effect.gen(function* () {
    const pollMs = Duration.toMillis(Duration.fromInputUnsafe(options.pollInterval ?? "1 second"));
    const leaseMs = Duration.toMillis(Duration.fromInputUnsafe(options.lease ?? "30 seconds"));
    const graceMs = Duration.toMillis(Duration.fromInputUnsafe(options.gracePeriod ?? "5 seconds"));
    const retentionMs = Duration.toMillis(Duration.fromInputUnsafe(options.retention ?? "1 day"));
    const maxStalls = options.maxStalls ?? 1;
    const pendingClaims = new Set<Promise<unknown>>();
    const trackClaim = <A>(promise: Promise<A>): Promise<A> => {
      pendingClaims.add(promise);
      void promise.then(
        () => pendingClaims.delete(promise),
        () => pendingClaims.delete(promise)
      );
      return promise;
    };
    const client = yield* Effect.acquireRelease(
      Effect.sync(() => postgres(options.databaseUrl, { max: options.max ?? 5, onnotice: () => {} })),
      opened =>
        Effect.promise(async () => {
          // An interrupted claim can still confirm rows and release them; let that finish before the pool closes.
          // A cleared timer, not Bun.sleep: a pending sleep would keep the process alive once the wait has won.
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              Promise.allSettled(pendingClaims),
              new Promise<void>(resolve => {
                timer = setTimeout(resolve, RECORD_TIMEOUT_MS);
              }),
            ]);
          } finally {
            if (timer !== undefined) clearTimeout(timer);
          }
          await opened.end({ timeout: 5 });
        })
    );
    const db = drizzle({ client });
    /** Workers of this host, by plugin and queue, to wake when a job of theirs is ready. */
    const signals = new Map<string, Set<Signal>>();
    let halted = false;
    const wake = (plugin: string, queue: string) => {
      for (const signal of signals.get(signalKey(plugin, queue)) ?? []) signal.notify();
    };

    // Finished root jobs go after the retention once all their descendants are terminal, their
    // children with them (`on delete cascade`), by batches, so that no statement holds many rows
    // locked; a host that does not get the lock leaves the round to the one that has it.
    const purgeBatch = () =>
      db.transaction(async tx => {
        const [locked] = await tx.execute<{ locked: boolean }>(
          sql`select pg_try_advisory_xact_lock(${JOBS_RETENTION_LOCK}) as locked`
        );
        if (!locked?.locked) return 0;
        const deleted = await tx
          .delete(jobs)
          .where(
            inArray(
              jobs.id,
              tx
                .select({ id: jobs.id })
                .from(jobs)
                .where(
                  and(
                    sql`${jobs.parentId} is null`,
                    inArray(jobs.state, ["completed", "failed"]),
                    lt(jobs.finishedAt, sql`now() - ${retentionMs}::double precision * interval '1 millisecond'`),
                    // The root's cascade must not erase a descendant still running or waiting, at any depth.
                    sql`not exists (
                      with recursive descendants as (
                        select child.id, child.state from ${jobs} as child
                        where child.parent_id = ${jobs.id}
                        union all
                        select child.id, child.state from ${jobs} as child
                        join descendants on child.parent_id = descendants.id
                      )
                      select 1 from descendants
                      where descendants.state in ('waiting', 'active', 'waiting-children')
                    )`
                  )
                )
                .limit(RETENTION_BATCH)
            )
          )
          .returning({ id: jobs.id });
        return deleted.length;
      });
    const purge = Effect.tryPromise(async () => {
      // oxlint-disable-next-line no-await-in-loop -- one batch after the other, on purpose.
      while ((await purgeBatch()) === RETENTION_BATCH);
    });
    yield* purge.pipe(
      Effect.ignore,
      Effect.repeat(Schedule.spaced(Duration.minutes(1))),
      Effect.interruptible,
      Effect.forkScoped
    );

    /** Wakes the workers of these queues on every host, this one included. */
    const announce = (plugin: string, names: Iterable<string>) => {
      for (const name of names) {
        wake(plugin, name);
        void db.execute(sql`select pg_notify(${CHANNEL}, ${`${plugin} ${name}`})`).catch(() => {});
      }
    };
    /** Listens once a worker runs on this host. A missed notification costs a poll interval. */
    let listening: Promise<unknown> | undefined;
    const listen = () => {
      listening ??= client
        .listen(CHANNEL, payload => {
          const [plugin, name] = payload.split(" ");
          if (plugin !== undefined && name !== undefined) wake(plugin, name);
        })
        .catch(() => {
          listening = undefined;
        });
    };

    const connect: Effect.Effect<JobClient, never, Plugin | Scope.Scope> = Effect.gen(function* () {
      const { id: plugin, log } = yield* Plugin;
      const working = new Set<string>();
      /** The rate limits the plugin's workers use on this host, by key. */
      const limits = new Map<string, { readonly limit: number; readonly interval: Duration.Duration }>();
      let schedulerStarted = false;
      const wakeAll = (names: Iterable<string>) => announce(plugin, names);

      const enqueue: JobClient["enqueue"] = (job, payload, enqueueOptions = {}) =>
        Effect.gen(function* () {
          if (enqueueOptions.children !== undefined) {
            const flow = yield* encodeFlow(job, payload, enqueueOptions);
            const touched = new Set<string>();
            const added = yield* query("enqueue", () =>
              db.transaction(tx => insertFlow(tx, plugin, flow, undefined, touched))
            );
            wakeAll(touched);
            return String(added.id);
          }
          const encoded = yield* encodePayload(job, payload);
          const delayMs =
            enqueueOptions.delay === undefined ? 0 : Duration.toMillis(Duration.fromInputUnsafe(enqueueOptions.delay));
          const added = yield* query("enqueue", () =>
            insertJob(db, {
              plugin,
              queue: job.name,
              key: enqueueOptions.key,
              payload: encoded,
              settings: storedSettings(job),
              delayMs,
            })
          );
          // A delayed job wakes the workers too, so that they plan their next look at the queue.
          wakeAll([job.name]);
          return String(added.id);
        });

      const schedule: JobClient["schedule"] = (job, { name, cron, timezone = "UTC", payload }) =>
        Effect.gen(function* () {
          const parsed = yield* parseSchedule(job, name, cron, timezone);
          const encoded = yield* encodePayload(job, payload);
          const nextRunAt = Cron.next(parsed, new Date());
          yield* query("schedule", () =>
            db
              .insert(schedules)
              .values({
                plugin,
                queue: job.name,
                name,
                cron,
                timezone,
                payload: encoded,
                nextRunAt,
                ...storedSettings(job),
              })
              .onConflictDoUpdate({
                target: [schedules.plugin, schedules.queue, schedules.name],
                set: {
                  payload: encoded,
                  ...storedSettings(job),
                  cron,
                  timezone,
                  // The same expression keeps its next occurrence, which may be due already.
                  nextRunAt: sql`case when ${schedules.cron} = ${cron} and ${schedules.timezone} = ${timezone}
                    then ${schedules.nextRunAt} else ${nextRunAt} end`,
                },
              })
          );
        });

      const unschedule: JobClient["unschedule"] = (job, name) =>
        query("unschedule", () =>
          db
            .delete(schedules)
            .where(and(eq(schedules.plugin, plugin), eq(schedules.queue, job.name), eq(schedules.name, name)))
        ).pipe(Effect.asVoid);

      const get = <P, A, R>(
        job: JobDefinition<P, A, R>,
        id: string
      ): Effect.Effect<Option.Option<JobInfo<A>>, JobsUnavailable | InvalidJobResult> =>
        Effect.gen(function* () {
          if (!/^\d{1,15}$/u.test(id)) return Option.none();
          const [row] = yield* query("get", () =>
            db
              .select({
                state: jobs.state,
                delayed: sql<boolean>`${jobs.runAt} > now()`,
                result: jobs.result,
                errorType: jobs.errorType,
              })
              .from(jobs)
              .where(and(eq(jobs.id, Number(id)), eq(jobs.plugin, plugin), eq(jobs.queue, job.name)))
          );
          if (!row) return Option.none();
          const state: JobState = row.state === "waiting" && row.delayed ? "delayed" : row.state;
          if (state === "completed") return Option.some({ id, state, result: yield* decodeResult(job, row.result) });
          if (state === "failed" && row.errorType !== null) return Option.some({ id, state, errorType: row.errorType });
          return Option.some({ id, state });
        });

      const contextOf = (job: AnyJob, row: Claimed): JobContext => ({
        id: String(row.id),
        job: job.name,
        attempt: row.attempts,
        jobs: jobClient,
        children: of =>
          query("children", () =>
            db
              .select({ result: jobs.result })
              .from(jobs)
              .where(
                and(
                  eq(jobs.parentId, row.id),
                  eq(jobs.plugin, plugin),
                  eq(jobs.queue, of.name),
                  eq(jobs.state, "completed")
                )
              )
              .orderBy(jobs.id)
          ).pipe(Effect.flatMap(rows => Effect.forEach(rows, each => decodeResult(of, each.result)))),
        failedChildren: query("children", () =>
          db
            .select({ failed: count() })
            .from(jobs)
            .where(and(eq(jobs.parentId, row.id), eq(jobs.plugin, plugin), eq(jobs.state, "failed")))
        ).pipe(Effect.map(([counted]) => counted?.failed ?? 0)),
      });

      /** Enqueues the due occurrences of the plugin's schedules, once each. */
      const runSchedules = query("schedule", () =>
        db.transaction(async tx => {
          const due = await tx
            .select({
              queue: schedules.queue,
              name: schedules.name,
              cron: schedules.cron,
              timezone: schedules.timezone,
              payload: schedules.payload,
              maxAttempts: schedules.maxAttempts,
              backoffType: schedules.backoffType,
              backoffMs: schedules.backoffMs,
              maxBackoffMs: schedules.maxBackoffMs,
              nextRunAt: schedules.nextRunAt,
              nowMs: sql<number>`(extract(epoch from now()) * 1000)::float8`,
            })
            .from(schedules)
            .where(and(eq(schedules.plugin, plugin), lte(schedules.nextRunAt, sql`now()`)))
            .for("update", { skipLocked: true });
          for (const each of due) {
            const parsed = Cron.parse(each.cron, each.timezone);
            if (Result.isFailure(parsed)) continue;
            // oxlint-disable-next-line no-await-in-loop -- one transaction, one connection: in order.
            await insertJob(tx, {
              plugin,
              queue: each.queue,
              // One job per occurrence, whichever host gets there first.
              key: `schedule:${each.name}:${each.nextRunAt.toISOString()}`,
              payload: each.payload as Json,
              settings: {
                maxAttempts: each.maxAttempts,
                backoffType: each.backoffType === "fixed" ? "fixed" : "exponential",
                backoffMs: each.backoffMs,
                maxBackoffMs: each.maxBackoffMs,
              },
            });
            // oxlint-disable-next-line no-await-in-loop -- same.
            await tx
              .update(schedules)
              .set({ nextRunAt: Cron.next(parsed.success, new Date(each.nowMs)) })
              .where(and(eq(schedules.plugin, plugin), eq(schedules.queue, each.queue), eq(schedules.name, each.name)));
          }
          return due.map(each => each.queue);
        })
      ).pipe(Effect.tap(names => Effect.sync(() => wakeAll(names))));

      const work = <const Jobs extends readonly AnyJob[]>(...definitions: Jobs) =>
        Effect.gen(function* () {
          const names = new Set<string>();
          for (const definition of definitions) {
            if (working.has(definition.name) || names.has(definition.name)) {
              return yield* Effect.fail(new WorkerAlreadyRunning({ job: definition.name }));
            }
            names.add(definition.name);
          }
          yield* checkRateLimits(limits, definitions);
          const limiters = new Set(definitions.flatMap(definition => definition.settings.rateLimit?.key ?? []));
          if (limiters.size > 0) {
            yield* query("work", () =>
              db
                .insert(rateLimits)
                .values([...limiters].map(limiter => ({ plugin, limiter })))
                .onConflictDoNothing()
            );
          }
          listen();
          const context = yield* Effect.context<JobServices<Jobs>>();
          for (const definition of definitions) {
            working.add(definition.name);
            yield* startWorker(definition, context as Context.Context<unknown>);
          }
          if (!schedulerStarted) {
            schedulerStarted = true;
            yield* runSchedules.pipe(
              recover(log, "jobs schedules failed", {}, pollMs),
              Effect.repeat(Schedule.spaced(Duration.millis(Math.min(pollMs, 1_000)))),
              Effect.interruptible,
              Effect.forkScoped
            );
          }
        });

      /** One queue's worker on this host, stopped by the closing of the calling scope. */
      const startWorker = (job: AnyJob, context: Context.Context<unknown>) =>
        Effect.gen(function* () {
          const signal = makeSignal();
          const key = signalKey(plugin, job.name);
          const set = signals.get(key) ?? new Set();
          set.add(signal);
          signals.set(key, set);
          /** Jobs running here, by lease token; `renewedAt` is when their lease was last sent. */
          const running = new Map<
            string,
            { readonly fiber: Fiber.Fiber<unknown, unknown>; renewedAt: number; lost?: "refused" | "expired" }
          >();
          let closing = false;
          const fields = { job: job.name };
          const { concurrency, rateLimit } = job.settings;
          const intervalMs = rateLimit === undefined ? 0 : Duration.toMillis(rateLimit.interval);

          const claimRows = (tx: Queryable, limit: number) =>
            tx
              .update(jobs)
              .set({
                state: "active",
                attempts: sql`${jobs.attempts} + 1`,
                lockToken: sql`gen_random_uuid()`,
                lockedUntil: nowPlus(leaseMs),
              })
              .where(
                inArray(
                  jobs.id,
                  tx
                    .select({ id: jobs.id })
                    .from(jobs)
                    .where(
                      and(
                        eq(jobs.plugin, plugin),
                        eq(jobs.queue, job.name),
                        eq(jobs.state, "waiting"),
                        lte(jobs.runAt, sql`now()`)
                      )
                    )
                    .orderBy(jobs.runAt, jobs.id)
                    .limit(limit)
                    .for("update", { skipLocked: true })
                )
              )
              .returning({
                id: jobs.id,
                payload: jobs.payload,
                attempts: jobs.attempts,
                maxAttempts: jobs.maxAttempts,
                backoffType: jobs.backoffType,
                backoffMs: jobs.backoffMs,
                maxBackoffMs: jobs.maxBackoffMs,
                lockToken: jobs.lockToken,
              })
              .then(rows =>
                rows.flatMap(row => (row.lockToken === null ? [] : [{ ...row, lockToken: row.lockToken }]))
              );

          /** Takes up to `free` jobs; `waitMs` says when the rate limit lets the next one start. */
          const claimOnce = async (free: number): Promise<{ readonly rows: Claimed[]; readonly waitMs?: number }> => {
            if (rateLimit === undefined) return { rows: await claimRows(db, free) };
            return db.transaction(async tx => {
              const [window] = await tx
                .select({
                  count: rateLimits.windowCount,
                  expired: sql<boolean>`${rateLimits.windowStartedAt} is null
                    or ${rateLimits.windowStartedAt} + ${intervalMs}::double precision * interval '1 millisecond'
                      <= clock_timestamp()`,
                  remainingMs: sql<number>`coalesce(extract(epoch from (${rateLimits.windowStartedAt}
                    + ${intervalMs}::double precision * interval '1 millisecond' - clock_timestamp())) * 1000, 0)::float8`,
                })
                .from(rateLimits)
                .where(and(eq(rateLimits.plugin, plugin), eq(rateLimits.limiter, rateLimit.key)))
                .for("update");
              if (!window) throw new Error("the rate limit of the job is not recorded");
              const used = window.expired ? 0 : window.count;
              const allowed = rateLimit.limit - used;
              if (allowed <= 0) return { rows: [], waitMs: window.remainingMs };
              const rows = await claimRows(tx, Math.min(free, allowed));
              if (rows.length > 0) {
                await tx
                  .update(rateLimits)
                  .set({
                    windowCount: used + rows.length,
                    // When the jobs started, not when the transaction did: it may have waited
                    // for the window's lock, and a window dated earlier would end too soon.
                    ...(window.expired ? { windowStartedAt: sql`clock_timestamp()` } : {}),
                  })
                  .where(and(eq(rateLimits.plugin, plugin), eq(rateLimits.limiter, rateLimit.key)));
              }
              const full = used + rows.length >= rateLimit.limit;
              return full ? { rows, waitMs: window.expired ? intervalMs : window.remainingMs } : { rows };
            });
          };
          const claim = (free: number) =>
            Effect.suspend(() => {
              const pending = trackClaim(claimOnce(free));
              return Effect.tryPromise({
                try: () => pending,
                catch: cause => new JobsUnavailable({ operation: "work", cause }),
              }).pipe(
                // Interrupted while the claim ran: its SQL may still confirm rows, and the loop's
                // handoff will never see them. The result or the interrupt wins, never both, so
                // exactly one side owns the rows: the handoff, or this late release.
                Effect.onInterrupt(() =>
                  Effect.sync(() => {
                    void trackClaim(
                      pending.then(
                        claimed =>
                          Promise.all(
                            claimed.rows.map(row =>
                              Effect.runPromise(release(row)).catch(cause =>
                                log.error("late job release failed", {
                                  ...fields,
                                  id: String(row.id),
                                  errorType: errorType(cause),
                                })
                              )
                            )
                          ),
                        () => {}
                      )
                    );
                  })
                )
              );
            });

          /** When the next delayed job of the queue is due, in milliseconds from now. */
          const nextDueMs = query("work", () =>
            db
              .select({
                ms: sql<number | null>`(extract(epoch from (min(${jobs.runAt}) - now())) * 1000)::float8`,
              })
              .from(jobs)
              .where(and(eq(jobs.plugin, plugin), eq(jobs.queue, job.name), eq(jobs.state, "waiting")))
          ).pipe(Effect.map(([row]) => row?.ms ?? undefined));

          const fenced = (row: Claimed) =>
            and(eq(jobs.id, row.id), eq(jobs.plugin, plugin), eq(jobs.lockToken, row.lockToken));

          /** Gives the attempt back: the job waits again, its attempt not counted. */
          const release = (row: Claimed) =>
            record(() =>
              db
                .update(jobs)
                .set({ state: "waiting", attempts: sql`${jobs.attempts} - 1`, lockToken: null, lockedUntil: null })
                .where(fenced(row))
            ).pipe(Effect.tap(() => Effect.sync(() => wakeAll([job.name]))));

          const complete = (row: Claimed, result: Json) =>
            record(() =>
              db.transaction(async tx => {
                const ready = new Set<string>();
                const [done] = await tx
                  .update(jobs)
                  .set({ state: "completed", result, finishedAt: sql`now()`, lockToken: null, lockedUntil: null })
                  .where(fenced(row))
                  .returning({ parentId: jobs.parentId });
                if (done !== undefined && done.parentId !== null)
                  await childrenDone(tx, plugin, done.parentId, 1, ready);
                return { ready, recorded: done !== undefined };
              })
            ).pipe(Effect.tap(({ ready }) => Effect.sync(() => wakeAll(ready))));

          const failAttempt = (row: Claimed, type: string, retry: boolean) =>
            record(() =>
              db.transaction(async tx => {
                const ready = new Set<string>();
                if (retry && row.attempts < row.maxAttempts) {
                  const delay = backoffDelay(
                    {
                      type: row.backoffType === "fixed" ? "fixed" : "exponential",
                      delay: Duration.millis(row.backoffMs),
                      maxDelay: Duration.millis(row.maxBackoffMs),
                    },
                    row.attempts
                  );
                  const retried = await tx
                    .update(jobs)
                    .set({
                      state: "waiting",
                      errorType: type,
                      runAt: nowPlus(Duration.toMillis(delay)),
                      lockToken: null,
                      lockedUntil: null,
                    })
                    .where(fenced(row))
                    .returning({ id: jobs.id });
                  return { ready, final: false, recorded: retried.length > 0 };
                }
                const failed = await failForGood(tx, plugin, row.id, type, row.lockToken, ready);
                return { ready, final: true, recorded: failed };
              })
            ).pipe(Effect.tap(({ ready }) => Effect.sync(() => wakeAll(ready))));

          /**
           * Runs one attempt, then records how it ended. An interruption gives the job back when the
           * worker closes, records nothing when the lease was lost (another host has the job), and
           * is a failed attempt otherwise (the handler interrupted itself).
           */
          const run = (row: Claimed) =>
            Effect.uninterruptibleMask(restore =>
              restore(Effect.scoped(job.process(row.payload, contextOf(job, row)))).pipe(
                Effect.provideContext(context),
                Effect.exit,
                Effect.flatMap((exit): Effect.Effect<unknown, JobsUnavailable> => {
                  const lost = running.get(row.lockToken)?.lost;
                  if (lost !== undefined) {
                    return Effect.sync(() =>
                      log.warn("job lease lost", { ...fields, id: String(row.id), reason: lost })
                    );
                  }
                  // The outcome touched no row: another host took the job meanwhile, unnoticed.
                  const leaseLost = Effect.sync(() =>
                    log.warn("job lease lost", { ...fields, id: String(row.id), reason: "refused" })
                  );
                  if (Exit.isSuccess(exit)) {
                    return complete(row, exit.value).pipe(
                      Effect.flatMap(({ recorded }) => (recorded ? Effect.void : leaseLost))
                    );
                  }
                  const interrupted = Cause.hasInterruptsOnly(exit.cause);
                  if (interrupted && closing) return release(row);
                  const failure = Cause.findError(exit.cause);
                  const error = Result.isSuccess(failure) ? failure.success : Cause.squash(exit.cause);
                  const type = interrupted ? INTERRUPTED : errorType(error);
                  const retry = interrupted || !Result.isSuccess(failure) || job.isRetryable(error);
                  return failAttempt(row, type, retry).pipe(
                    Effect.flatMap(({ final, recorded }) =>
                      recorded
                        ? Effect.sync(() =>
                            log.warn("job attempt failed", {
                              ...fields,
                              id: String(row.id),
                              attempt: row.attempts,
                              errorType: type,
                              final,
                            })
                          )
                        : leaseLost
                    )
                  );
                }),
                // A write that fails leaves the job to its lease: it is taken again once it expires.
                Effect.catchCause(cause =>
                  Effect.sync(() =>
                    log.error("job outcome not recorded", {
                      ...fields,
                      id: String(row.id),
                      errorType: errorType(Cause.squash(cause)),
                    })
                  )
                )
              )
            );

          const start = (row: Claimed, renewedAt: number) => {
            const fiber = Effect.runForkWith(context)(
              run(row).pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    running.delete(row.lockToken);
                    signal.notify();
                  })
                )
              )
            );
            running.set(row.lockToken, { fiber, renewedAt });
          };

          const fibers = () => [...running.values()].map(entry => entry.fiber);

          /** Interrupts the handlers of leases this host no longer holds: they record nothing. */
          const drop = (tokens: Iterable<string>, reason: "refused" | "expired") => {
            for (const token of tokens) {
              const entry = running.get(token);
              if (!entry || entry.lost) continue;
              entry.lost = reason;
              Effect.runFork(Fiber.interrupt(entry.fiber));
            }
          };

          const loop = Effect.gen(function* () {
            for (;;) {
              if (closing) break;
              const free = concurrency - running.size;
              if (halted || free <= 0) {
                yield* signal.wait(pollMs);
                continue;
              }
              const claimedAt = Date.now();
              const claimed = yield* Effect.uninterruptibleMask(restore =>
                restore(claim(free)).pipe(
                  Effect.flatMap(result => {
                    // Do not let closing slip between the claim's answer and its handoff.
                    if (closing) {
                      // In parallel: each release can wait out its record timeout, inside the
                      // uninterruptible mask that the shutdown's interrupt waits for.
                      return Effect.forEach(result.rows, release, { discard: true, concurrency: "unbounded" }).pipe(
                        Effect.as(result)
                      );
                    }
                    for (const row of result.rows) start(row, claimedAt);
                    return Effect.succeed(result);
                  })
                )
              );
              if (closing) break;
              if (claimed.waitMs !== undefined) {
                yield* signal.wait(Math.min(pollMs, Math.max(1, claimed.waitMs)));
                continue;
              }
              if (claimed.rows.length === free) continue;
              const due = yield* nextDueMs;
              // Ready jobs that another host holds locked for a moment: look again soon, without spinning.
              yield* signal.wait(due === undefined ? pollMs : Math.min(pollMs, Math.max(MIN_WAIT_MS, due)));
            }
          }).pipe(recover(log, "jobs worker failed", fields, pollMs), Effect.repeat({ until: () => closing }));

          /**
           * Renews the leases of the running jobs. A lease that is no longer this host's (another
           * host took the job after it expired) is dropped; so is one this host could not renew
           * before it expired (the database did not answer).
           */
          const renew = Effect.suspend(() => {
            const tokens = [...running].filter(([, entry]) => !entry.lost).map(([token]) => token);
            if (tokens.length === 0) return Effect.void;
            const sentAt = Date.now();
            return query("work", () =>
              db
                .update(jobs)
                .set({ lockedUntil: nowPlus(leaseMs) })
                .where(and(eq(jobs.plugin, plugin), eq(jobs.state, "active"), inArray(jobs.lockToken, tokens)))
                .returning({ lockToken: jobs.lockToken })
            ).pipe(
              Effect.map(rows => {
                const held = new Set(rows.map(row => row.lockToken));
                for (const token of tokens) {
                  const entry = running.get(token);
                  if (entry && held.has(token)) entry.renewedAt = sentAt;
                }
                drop(
                  tokens.filter(token => !held.has(token)),
                  "refused"
                );
              })
            );
          });
          // Bounded: a database that does not answer must not hold the next renewal.
          const heartbeat = renew.pipe(
            Effect.timeout(Duration.millis(leaseMs / 3)),
            recover(log, "jobs lease renewal failed", fields, 0),
            Effect.repeat(Schedule.spaced(Duration.millis(leaseMs / 3)))
          );
          /** Interrupts the jobs whose lease this host could not renew in time: on its own schedule. */
          const expiry = Effect.sync(() => {
            drop(expiredLeaseKeys(running, leaseMs), "expired");
          }).pipe(Effect.repeat(Schedule.spaced(Duration.millis(leaseExpiryIntervalMs(leaseMs)))));

          /** Gives back, or fails, the jobs of the queue whose holder went away. */
          const sweep = query("work", () =>
            db.transaction(async tx => {
              const ready = new Set<string>();
              const stalled = await tx
                .select({ id: jobs.id, stalls: jobs.stalls })
                .from(jobs)
                .where(
                  and(
                    eq(jobs.plugin, plugin),
                    eq(jobs.queue, job.name),
                    eq(jobs.state, "active"),
                    lt(jobs.lockedUntil, sql`now()`)
                  )
                )
                .for("update", { skipLocked: true });
              for (const each of stalled) {
                if (each.stalls < maxStalls) {
                  // oxlint-disable-next-line no-await-in-loop -- one transaction, one connection: in order.
                  await tx
                    .update(jobs)
                    .set({
                      state: "waiting",
                      stalls: sql`${jobs.stalls} + 1`,
                      attempts: sql`${jobs.attempts} - 1`,
                      lockToken: null,
                      lockedUntil: null,
                    })
                    .where(eq(jobs.id, each.id));
                  ready.add(job.name);
                } else {
                  // oxlint-disable-next-line no-await-in-loop -- same.
                  await failForGood(tx, plugin, each.id, STALLED, undefined, ready);
                }
              }
              return { ready, stalled: stalled.length };
            })
          ).pipe(
            Effect.tap(({ ready, stalled }) =>
              Effect.sync(() => {
                if (stalled > 0) log.warn("stalled jobs taken back", { ...fields, stalled });
                wakeAll(ready);
              })
            ),
            recover(log, "jobs stall check failed", fields, 0),
            Effect.repeat(Schedule.spaced(Duration.millis(Math.max(leaseMs / 2, pollMs))))
          );

          const loopFiber = yield* Effect.forkDetach(loop);
          const helpers = yield* Effect.forkDetach(
            Effect.all([heartbeat, expiry, sweep], { concurrency: "unbounded", discard: true })
          );
          yield* Effect.addFinalizer(() =>
            Effect.gen(function* () {
              closing = true;
              signal.notify();
              const deadline = Date.now() + graceMs;
              // The loop ends its claim, if one runs, and gives back what came after the close.
              yield* Fiber.await(loopFiber).pipe(Effect.timeoutOption(Duration.millis(graceMs)));
              yield* Fiber.interrupt(loopFiber);
              const remaining = Math.max(0, deadline - Date.now());
              yield* Fiber.awaitAll(fibers()).pipe(Effect.timeoutOption(Duration.millis(remaining)));
              // Interrupted jobs give their attempt back before their fiber ends.
              yield* Fiber.interruptAll(fibers());
              yield* Fiber.interrupt(helpers);
              set.delete(signal);
              if (set.size === 0) signals.delete(key);
              working.delete(job.name);
            })
          );
        });

      const jobClient: JobClient = { work, enqueue, schedule, unschedule, get };
      return jobClient;
    });

    return {
      jobs: { connect },
      halt: Effect.sync(() => {
        halted = true;
        for (const set of signals.values()) for (const signal of set) signal.notify();
      }),
    };
  });

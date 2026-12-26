/**
 * The jobs port on BullMQ and Redis, through Bun's built-in Redis client: BullMQ only loads
 * `ioredis` when it is given connection options instead of a client, which this backend never does.
 *
 * Each plugin's queues live under the prefix `<host prefix>:<plugin id>`: one BullMQ queue per job,
 * named after it. BullMQ brings what the port needs: the `limiter` of a worker is the queue's rate
 * limit (shared by every worker of the queue), `FlowProducer` adds flows, `upsertJobScheduler`
 * keeps cron schedules, and a custom job id makes the idempotency key.
 *
 * What BullMQ stores of a failure is the type the core's `errorType` reads, never its message: the
 * error handed to BullMQ carries the type as its message and stack.
 *
 * @module
 */
import { errorType } from "@neotamia/ntplatform-core";
import { Plugin } from "@neotamia/ntplatform-sdk";
import {
  InvalidJobResult,
  InvalidSchedule,
  JobsUnavailable,
  WorkerAlreadyRunning,
  decodeResult,
  encodeFlow,
  encodePayload,
  isJobName,
  type AnyJob,
  type ChildJobFailed,
  type EncodedFlowNode,
  type JobClient,
  type JobContext,
  type JobDefinition,
  type JobInfo,
  type JobServices,
  type JobsBackend,
  type JobStalled,
  type JobState,
  type Json,
} from "@neotamia/ntplatform-sdk/jobs";
import { RedisClient } from "bun";
import {
  FlowProducer,
  Job,
  Queue,
  UnrecoverableError,
  WaitingError,
  Worker,
  createBunRedisClient,
  type FlowJob,
  type JobsOptions,
} from "bullmq";
import { Cause, Context, Cron, Duration, Effect, Exit, Fiber, Option, Result, type Scope } from "effect";

export interface BullmqJobsOptions {
  /** `redis://` or `rediss://` URL of the Redis server. */
  readonly url: string;
  /**
   * Prefix of this host's keys: a plugin's queues live under `<prefix>:<plugin id>`. Hosts that
   * share a Redis server and work the same plugins share it; others take their own. Defaults to
   * `ntplatform`.
   */
  readonly prefix?: string;
  /** How long a job taken by a worker stays its own without a renewal. Defaults to 30 seconds. */
  readonly lease?: Duration.Input;
  /**
   * How long running jobs get to finish when their plugin stops, before they are interrupted and
   * given back. Keep it under the manager's `disableTimeout`. Defaults to 5 seconds.
   */
  readonly gracePeriod?: Duration.Input;
  /** Stalls a job survives (taken again); the next one fails it with `JobStalled`. Defaults to 1. */
  readonly maxStalls?: number;
  /** How long finished jobs (and their idempotency keys) are kept. Defaults to 1 day. */
  readonly retention?: Duration.Input;
}

/** Error types the backend records itself. */
const CHILD_FAILED: ChildJobFailed["_tag"] = "ChildJobFailed";
const STALLED: JobStalled["_tag"] = "JobStalled";

/** A type as `errorType` returns it: anything else in `failedReason` was written by BullMQ. */
const ERROR_TYPE = /^[A-Z][A-Za-z0-9]{0,47}$/u;

/** The error type of a failed job, from what BullMQ recorded. */
function failedType(reason: string | undefined): string {
  if (reason !== undefined && ERROR_TYPE.test(reason)) return reason;
  if (reason?.startsWith("child ")) return CHILD_FAILED;
  if (reason?.includes("stalled")) return STALLED;
  return "Error";
}

/** An error whose message and stack are only its type: what BullMQ stores of it. */
function typedError(type: string, retry: boolean): Error {
  const error = retry ? new Error(type) : new UnrecoverableError(type);
  error.stack = type;
  return error;
}

/**
 * The BullMQ id of a job with an idempotency key. BullMQ refuses `:` and integer ids: the key is
 * percent-encoded behind a prefix.
 */
const keyId = (key: string) => `key-${encodeURIComponent(key)}`;

const query = <A>(operation: JobsUnavailable["operation"], run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: cause => new JobsUnavailable({ operation, cause }) });

/**
 * The backend, open until the scope closes. Its connection opens at once, and reconnects on its
 * own when the server goes away.
 */
export const makeBullmqJobs = (options: BullmqJobsOptions): Effect.Effect<JobsBackend, never, Scope.Scope> =>
  Effect.gen(function* () {
    const hostPrefix = options.prefix ?? "ntplatform";
    const leaseMs = Duration.toMillis(Duration.fromInputUnsafe(options.lease ?? "30 seconds"));
    const graceMs = Duration.toMillis(Duration.fromInputUnsafe(options.gracePeriod ?? "5 seconds"));
    const retentionSeconds = Math.ceil(
      Duration.toMillis(Duration.fromInputUnsafe(options.retention ?? "1 day")) / 1_000
    );
    const maxStalls = options.maxStalls ?? 1;
    const keep = { removeOnComplete: { age: retentionSeconds }, removeOnFail: { age: retentionSeconds } };
    const connection = yield* Effect.acquireRelease(
      Effect.sync(() => createBunRedisClient(new RedisClient(options.url))),
      client => Effect.promise(() => client.quit().catch(() => client.disconnect()))
    );
    const jobOptions = (job: AnyJob, key: string | undefined): JobsOptions => ({
      attempts: job.settings.attempts,
      backoff: { type: job.settings.backoff.type, delay: Duration.toMillis(job.settings.backoff.delay) },
      ...keep,
      ...(key === undefined ? {} : { jobId: keyId(key) }),
    });

    const workers = new Set<Worker>();
    let halted = false;

    const connect: Effect.Effect<JobClient, never, Plugin | Scope.Scope> = Effect.gen(function* () {
      const { id: plugin, log } = yield* Plugin;
      const prefix = `${hostPrefix}:${plugin}`;
      const queues = new Map<string, Queue>();
      const working = new Set<string>();
      const reportError = (event: string, name?: string) => (error: unknown) =>
        log.error(event, { ...(name === undefined ? {} : { job: name }), errorType: errorType(error) });
      const queueOf = (name: string) => {
        const existing = queues.get(name);
        if (existing) return existing;
        const queue = new Queue(name, { connection, prefix });
        queue.on("error", reportError("jobs queue error", name));
        queues.set(name, queue);
        return queue;
      };
      let flows: FlowProducer | undefined;
      const flowProducer = () => {
        if (flows) return flows;
        flows = new FlowProducer({ connection, prefix });
        flows.on("error", reportError("jobs flow error"));
        return flows;
      };
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => Promise.allSettled([...[...queues.values()].map(queue => queue.close()), flows?.close()]))
      );

      const flowJob = (node: EncodedFlowNode, onFailure: "fail" | "ignore" | undefined): FlowJob => ({
        name: node.job.name,
        queueName: node.job.name,
        data: node.payload,
        prefix,
        opts: {
          ...jobOptions(node.job, node.key),
          ...(onFailure === undefined
            ? {}
            : onFailure === "fail"
              ? { failParentOnFailure: true }
              : { ignoreDependencyOnFailure: true }),
        },
        children: node.children.map(each => flowJob(each, node.onChildFailure)),
      });

      const enqueue: JobClient["enqueue"] = (job, payload, enqueueOptions = {}) =>
        Effect.gen(function* () {
          if (enqueueOptions.children !== undefined) {
            const flow = yield* encodeFlow(job, payload, enqueueOptions);
            if (flow.key !== undefined) {
              // A flow enqueued again adds nothing: its parent, found by its key, keeps its children.
              const existing = yield* query("enqueue", () => Job.fromId(queueOf(job.name), keyId(flow.key ?? "")));
              if (existing?.id !== undefined) return existing.id;
            }
            const added = yield* query("enqueue", () => flowProducer().add(flowJob(flow, undefined)));
            return added.job.id ?? "";
          }
          const encoded = yield* encodePayload(job, payload);
          const delay =
            enqueueOptions.delay === undefined ? 0 : Duration.toMillis(Duration.fromInputUnsafe(enqueueOptions.delay));
          const added = yield* query("enqueue", () =>
            queueOf(job.name).add(job.name, encoded, {
              ...jobOptions(job, enqueueOptions.key),
              ...(delay > 0 ? { delay } : {}),
            })
          );
          return added.id ?? "";
        });

      const schedule: JobClient["schedule"] = (job, { name, cron, timezone = "UTC", payload }) =>
        Effect.gen(function* () {
          // The port's expression syntax is Effect's; BullMQ reads the same five or six fields.
          if (!isJobName(name) || Result.isFailure(Cron.parse(cron, timezone))) {
            return yield* Effect.fail(new InvalidSchedule({ job: job.name, schedule: name }));
          }
          const encoded = yield* encodePayload(job, payload);
          yield* query("schedule", () =>
            queueOf(job.name).upsertJobScheduler(
              name,
              { pattern: cron, tz: timezone },
              { name: job.name, data: encoded, opts: jobOptions(job, undefined) }
            )
          );
        });

      const unschedule: JobClient["unschedule"] = (job, name) =>
        query("unschedule", () => queueOf(job.name).removeJobScheduler(name)).pipe(Effect.asVoid);

      const get = <P, A, R>(
        job: JobDefinition<P, A, R>,
        id: string
      ): Effect.Effect<Option.Option<JobInfo<A>>, JobsUnavailable | InvalidJobResult> =>
        Effect.gen(function* () {
          const found = yield* query("get", async () => {
            // The state first: once it says the job finished, the job read after it holds its outcome.
            const state = await queueOf(job.name).getJobState(id);
            const stored = await Job.fromId(queueOf(job.name), id);
            return stored === undefined ? undefined : { stored, state };
          });
          if (found === undefined || found.state === "unknown") return Option.none();
          const state: JobState =
            found.state === "prioritized" || found.state === "waiting" ? "waiting" : (found.state as JobState);
          if (state === "completed") {
            return Option.some({ id, state, result: yield* decodeResult(job, found.stored.returnvalue) });
          }
          if (state === "failed") return Option.some({ id, state, errorType: failedType(found.stored.failedReason) });
          return Option.some({ id, state });
        });

      const contextOf = (job: AnyJob, stored: Job): JobContext => ({
        id: stored.id ?? "",
        job: job.name,
        attempt: stored.attemptsMade + 1,
        jobs: jobClient,
        children: of =>
          query("children", () => stored.getChildrenValues()).pipe(
            Effect.flatMap(values =>
              Effect.forEach(
                Object.entries(values)
                  .filter(([childKey]) => childKey.startsWith(`${prefix}:${of.name}:`))
                  .map(([, value]) => value as unknown),
                value => decodeResult(of, value)
              )
            )
          ),
        failedChildren: query("children", () => stored.getIgnoredChildrenFailures()).pipe(
          Effect.map(failures => Object.keys(failures).length)
        ),
      });

      const work = <const Jobs extends readonly AnyJob[]>(...definitions: Jobs) =>
        Effect.gen(function* () {
          const names = new Set<string>();
          for (const definition of definitions) {
            if (working.has(definition.name) || names.has(definition.name)) {
              return yield* Effect.fail(new WorkerAlreadyRunning({ job: definition.name }));
            }
            names.add(definition.name);
          }
          const context = yield* Effect.context<JobServices<Jobs>>();
          for (const definition of definitions) {
            working.add(definition.name);
            yield* startWorker(definition, context as Context.Context<unknown>);
          }
        });

      const startWorker = (job: AnyJob, context: Context.Context<unknown>) =>
        Effect.gen(function* () {
          const running = new Set<Fiber.Fiber<Json, unknown>>();
          const { concurrency, rateLimit } = job.settings;
          const processor = async (stored: Job, token?: string): Promise<Json> => {
            const fiber = Effect.runForkWith(context)(Effect.scoped(job.process(stored.data, contextOf(job, stored))));
            running.add(fiber);
            const exit = await Effect.runPromise(Fiber.await(fiber)).finally(() => running.delete(fiber));
            if (Exit.isSuccess(exit)) return exit.value;
            if (Cause.hasInterruptsOnly(exit.cause)) {
              // The plugin stops: the job waits again, its attempt not counted.
              await stored.moveToWait(token);
              throw new WaitingError();
            }
            const failure = Cause.findError(exit.cause);
            const error = Result.isSuccess(failure) ? failure.success : Cause.squash(exit.cause);
            const type = errorType(error);
            const retry = Result.isSuccess(failure) ? job.isRetryable(error) : true;
            log.warn("job attempt failed", {
              job: job.name,
              id: stored.id,
              attempt: stored.attemptsMade + 1,
              errorType: type,
              final: !retry || stored.attemptsMade + 1 >= (stored.opts.attempts ?? 1),
            });
            throw typedError(type, retry);
          };
          const worker = new Worker(job.name, processor, {
            connection,
            prefix,
            concurrency,
            lockDuration: leaseMs,
            stalledInterval: Math.max(1_000, leaseMs / 2),
            maxStalledCount: maxStalls,
            ...(rateLimit === undefined
              ? {}
              : { limiter: { max: rateLimit.limit, duration: Duration.toMillis(rateLimit.interval) } }),
            autorun: false,
          });
          worker.on("error", reportError("jobs worker error", job.name));
          workers.add(worker);
          if (!halted) void worker.run().catch(reportError("jobs worker error", job.name));
          yield* Effect.addFinalizer(() =>
            Effect.promise(async () => {
              const deadline = Date.now() + graceMs;
              // Stops taking jobs, and waits for the running ones.
              const closed = worker.close();
              const fibers = [...running];
              await Promise.race([
                Effect.runPromise(Fiber.awaitAll(fibers)),
                Bun.sleep(Math.max(0, deadline - Date.now())),
              ]);
              // Interrupted jobs move back to their queue before their processor returns.
              await Effect.runPromise(Fiber.interruptAll([...running]));
              const done = await Promise.race([closed.then(() => true), Bun.sleep(graceMs).then(() => false)]);
              if (!done) await worker.close(true);
              workers.delete(worker);
              working.delete(job.name);
            })
          );
        });

      const jobClient: JobClient = { work, enqueue, schedule, unschedule, get };
      return jobClient;
    });

    return {
      jobs: { connect },
      halt: Effect.promise(async () => {
        halted = true;
        // Running jobs go on; no worker takes another one.
        await Promise.allSettled([...workers].map(worker => worker.pause(true)));
      }),
    };
  });

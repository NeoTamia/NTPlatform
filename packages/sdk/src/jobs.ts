/**
 * Background jobs for plugins: the port. It depends on no backend; the host picks one
 * (`@neotamia/ntplatform-jobs-postgres`, `@neotamia/ntplatform-jobs-bullmq`) and gives plugins the
 * {@link Jobs} service, which they list in `requires`.
 *
 * A job is declared once with {@link defineJob}: its name, the Effect schemas of its payload and
 * result, its handler and how it runs (attempts, backoff, timeout, concurrency, rate limit). In its
 * `enable`, the plugin opens its {@link JobClient} with {@link connectJobs}, starts the workers of
 * its jobs with `work`, and enqueues jobs, flows (a parent that runs once its children are done)
 * and cron schedules.
 *
 * Each plugin only sees its own queues: the client is bound to the plugin's id, which the host
 * sets, and every queue it reaches is that plugin's. The workers belong to the plugin's scope:
 * disabling the plugin, or stopping the host, stops them. A job still running then gets a grace
 * period, is interrupted, and goes back to its queue without counting as an attempt: it runs again
 * after the restart. Delivery is at least once (a host that dies mid-job leaves it to be taken
 * again once its lease expires), so handlers must be idempotent.
 *
 * What a handler fails with is recorded and logged by its type only (see `errorType` in the core),
 * never by its message: as for `enable`, a plugin that wants to explain a failure logs it itself.
 *
 * @example
 * ```ts
 * const enrich = defineJob({
 *   name: "enrich",
 *   payload: Schema.Struct({ placeId: Schema.String }),
 *   result: Schema.Struct({ rating: Schema.Number }),
 *   attempts: 5,
 *   backoff: { delay: "1 second" },
 *   rateLimit: { limit: 10, interval: "1 second" },
 *   handler: ({ placeId }) => places.details(placeId),
 * });
 *
 * export default definePlugin({
 *   id: "scout",
 *   name: "Scout",
 *   requires: [Jobs],
 *   enable: Effect.gen(function* () {
 *     const jobs = yield* connectJobs;
 *     yield* jobs.work(enrich);
 *     yield* jobs.enqueue(enrich, { placeId: "abc" }, { key: "abc" });
 *   }),
 * });
 * ```
 *
 * @module
 */
import { Context, Data, Duration, Effect, Option, Schema, type Scope } from "effect";
import type { Plugin } from "./index";

/** A job or schedule name: kebab-case, starting with a letter, as plugin ids. */
export const JOB_NAME_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/u;

/** Longest job or schedule name accepted. */
export const JOB_NAME_MAX_LENGTH = 64;

/** Whether `name` is a valid job or schedule name. */
export const isJobName = (name: string): boolean => name.length <= JOB_NAME_MAX_LENGTH && JOB_NAME_PATTERN.test(name);

/** A JSON value, as payloads and results are stored. */
export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };

/**
 * Longest delay a setting accepts: 2^31 - 1 milliseconds (about 24.8 days), what timers and the
 * backends' integer columns hold.
 */
export const MAX_DELAY: Duration.Duration = Duration.millis(2 ** 31 - 1);

/** How long a failed attempt waits before the next one. */
export interface Backoff {
  /** `exponential` (the default) doubles the delay after each failed attempt; `fixed` keeps it. */
  readonly type?: "exponential" | "fixed";
  /** Wait after the first failed attempt. */
  readonly delay: Duration.Input;
  /** Longest wait an exponential backoff reaches. Defaults to 1 hour, at most {@link MAX_DELAY}. */
  readonly maxDelay?: Duration.Input;
}

/**
 * At most `limit` jobs start per window of `interval`, across every host and worker.
 *
 * The window is fixed and opens with the first job that starts in it (the behaviour of BullMQ's
 * limiter): with a backlog, `limit` jobs start at once, then the next `limit` one `interval`
 * later. A sliding window of `interval` that straddles two fixed ones may therefore see up to
 * `2 x limit` starts: against an external quota counted on a sliding window, keep a margin (for
 * instance half the quota per window).
 */
export interface RateLimit {
  readonly limit: number;
  readonly interval: Duration.Input;
  /**
   * Name of a quota the plugin's jobs share (kebab-case): every job with the same key counts
   * against one window, whatever its queue. They must have the same `limit` and `interval`: `work`
   * refuses them otherwise, with {@link RateLimitMismatch}. Defaults to the job's name: its queue
   * alone, or the quota of the jobs whose key is that name.
   */
  readonly key?: string;
}

/** How a job runs, as {@link defineJob} resolved it. */
export interface JobSettings {
  /** Attempts in all, the first one included. */
  readonly attempts: number;
  readonly backoff: {
    readonly type: "exponential" | "fixed";
    readonly delay: Duration.Duration;
    readonly maxDelay: Duration.Duration;
  };
  /** How long one attempt may run before it fails with {@link JobTimeout}. */
  readonly timeout: Duration.Duration;
  /** Jobs of this queue that one host runs at once. */
  readonly concurrency: number;
  readonly rateLimit?: { readonly key: string; readonly limit: number; readonly interval: Duration.Duration };
}

/** The wait before the attempt that follows the `failedAttempts`-th failed one (1 for the first). */
export function backoffDelay(backoff: JobSettings["backoff"], failedAttempts: number): Duration.Duration {
  if (backoff.type === "fixed") return backoff.delay;
  const millis = Duration.toMillis(backoff.delay) * 2 ** Math.max(0, failedAttempts - 1);
  return Duration.millis(Math.min(millis, Duration.toMillis(backoff.maxDelay)));
}

/**
 * Share of the lease after which a job whose lease was not renewed is interrupted. The check runs
 * every twentieth of the lease, so the interruption comes by 0.55 of the lease after the last
 * renewal: before another host may take the job (once the lease ended), with the renewal period
 * (a third, BullMQ: a quarter, of the lease) to spare for when that renewal was. A healthy lease,
 * renewed every period, stays below unless a renewal takes longer than a sixth of the lease.
 */
const EXPIRY_SHARE = 0.5;

/** Milliseconds between the lease-expiry checks of a backend. */
export const leaseExpiryIntervalMs = (leaseMs: number): number => leaseMs / 20;

/** Keys of the running leases not renewed within half their lease, at `now`. */
export const expiredLeaseKeys = (
  running: ReadonlyMap<string, { readonly renewedAt: number }>,
  leaseMs: number,
  now: number = Date.now()
): string[] => {
  const expired = now - leaseMs * EXPIRY_SHARE;
  return [...running].filter(([, entry]) => entry.renewedAt <= expired).map(([key]) => key);
};

/** Where a job is. */
export type JobState =
  /** Ready to run: its delay or backoff, if any, has elapsed. */
  | "waiting"
  /** Not before a time: enqueued with a delay, or retried and waiting for its backoff. */
  | "delayed"
  | "active"
  /** A parent waiting for its children. */
  | "waiting-children"
  | "completed"
  | "failed";

/** What the client tells about a job. */
export interface JobInfo<A> {
  readonly id: string;
  readonly state: JobState;
  /** Set once the job completed. */
  readonly result?: A;
  /** Set once the job failed for good: the type of what its last attempt failed with. */
  readonly errorType?: string;
}

/** The backend did not answer: the operation did not happen, or it is not known whether it did. */
export class JobsUnavailable extends Data.TaggedError("JobsUnavailable")<{
  readonly operation: "enqueue" | "schedule" | "unschedule" | "get" | "children" | "work";
  /** What the backend failed with: kept for the host, never logged nor served. */
  readonly cause?: unknown;
}> {
  override get message(): string {
    return `the jobs backend did not answer (${this.operation})`;
  }
}

/** A payload does not match its job's schema: on enqueue, or when a stored one is read back. */
export class InvalidJobPayload extends Data.TaggedError("InvalidJobPayload")<{ readonly job: string }> {
  override get message(): string {
    return `invalid payload for job "${this.job}"`;
  }
}

/** A handler returned a value its job's result schema does not encode, or a stored one is invalid. */
export class InvalidJobResult extends Data.TaggedError("InvalidJobResult")<{ readonly job: string }> {
  override get message(): string {
    return `invalid result for job "${this.job}"`;
  }
}

/** An attempt outlived its job's `timeout`. */
export class JobTimeout extends Data.TaggedError("JobTimeout")<{ readonly job: string }> {
  override get message(): string {
    return `job "${this.job}" timed out`;
  }
}

/**
 * A job was taken by a host that went away without finishing it, more times than the backend
 * allows: it fails for good rather than take down host after host.
 */
export class JobStalled extends Data.TaggedError("JobStalled")<{ readonly job: string }> {
  override get message(): string {
    return `job "${this.job}" stalled`;
  }
}

/**
 * The attempt was interrupted while its worker did not stop: the handler interrupted itself (or a
 * fiber it waited on was). It counts as a failed attempt, retried after the backoff.
 */
export class JobInterrupted extends Data.TaggedError("JobInterrupted")<{ readonly job: string }> {
  override get message(): string {
    return `job "${this.job}" was interrupted`;
  }
}

/**
 * The flow the job belongs to failed (a child failed for good and the parent's policy is `fail`)
 * before the job started: it is cancelled.
 */
export class FlowFailed extends Data.TaggedError("FlowFailed")<{ readonly job: string }> {
  override get message(): string {
    return `the flow of job "${this.job}" failed`;
  }
}

/** A child of the job failed for good, and the flow said to fail the parent. */
export class ChildJobFailed extends Data.TaggedError("ChildJobFailed")<{ readonly job: string }> {
  override get message(): string {
    return `a child of job "${this.job}" failed`;
  }
}

/** The cron expression of a schedule does not parse, or its time zone is unknown. */
export class InvalidSchedule extends Data.TaggedError("InvalidSchedule")<{
  readonly job: string;
  readonly schedule: string;
}> {
  override get message(): string {
    return `invalid schedule "${this.schedule}" of job "${this.job}"`;
  }
}

/** The plugin already runs a worker for this job. */
export class WorkerAlreadyRunning extends Data.TaggedError("WorkerAlreadyRunning")<{ readonly job: string }> {
  override get message(): string {
    return `job "${this.job}" already has a worker`;
  }
}

/**
 * Jobs that share a rate limit key (see {@link RateLimit.key}) give it different settings: one
 * quota cannot have two limits.
 */
export class RateLimitMismatch extends Data.TaggedError("RateLimitMismatch")<{
  readonly job: string;
  readonly key: string;
}> {
  override get message(): string {
    return `job "${this.job}" gives the rate limit "${this.key}" other settings than another job`;
  }
}

/**
 * For backends: records the rate limits of these jobs among the ones a plugin's workers already
 * use (`known`, by key), or fails with {@link RateLimitMismatch} when a key gets other settings.
 * Records nothing on failure.
 */
export function checkRateLimits(
  known: Map<string, { readonly limit: number; readonly interval: Duration.Duration }>,
  jobs: readonly AnyJob[]
): Effect.Effect<void, RateLimitMismatch> {
  return Effect.suspend(() => {
    const added = new Map(known);
    for (const job of jobs) {
      const limit = job.settings.rateLimit;
      if (limit === undefined) continue;
      const existing = added.get(limit.key);
      if (existing === undefined) added.set(limit.key, limit);
      else if (existing.limit !== limit.limit || !Duration.equals(existing.interval, limit.interval)) {
        return Effect.fail(new RateLimitMismatch({ job: job.name, key: limit.key }));
      }
    }
    for (const [key, limit] of added) known.set(key, limit);
    return Effect.void;
  });
}

/**
 * A job, as {@link defineJob} declares it. `P` is the payload's type, `A` the result's, `R` the
 * services its handler requires, which `work` requires in turn.
 */
export interface JobDefinition<out P, out A, out R = never> {
  readonly name: string;
  readonly payload: Schema.Codec<P, unknown>;
  readonly result: Schema.Codec<A, unknown>;
  readonly settings: JobSettings;
  /**
   * For backends: decodes a stored payload, runs the handler within the timeout and encodes its
   * result. It fails with {@link InvalidJobPayload}, {@link InvalidJobResult}, {@link JobTimeout}
   * or what the handler failed with. {@link isRetryable} says whether to try again.
   */
  readonly process: (payload: unknown, context: JobContext) => Effect.Effect<Json, unknown, R>;
  /** For backends: whether a failure of `process` may pass on another attempt. */
  readonly isRetryable: (error: unknown) => boolean;
}

/** Any job, whatever its types. */
export type AnyJob = JobDefinition<unknown, unknown, unknown>;

/** The services a list of jobs requires. */
export type JobServices<Jobs extends readonly AnyJob[]> =
  Jobs[number] extends JobDefinition<unknown, unknown, infer R> ? R : never;

/** What a handler knows about the job it runs. */
export interface JobContext {
  readonly id: string;
  /** The job's name. */
  readonly job: string;
  /** This attempt, from 1. */
  readonly attempt: number;
  /** The plugin's client, to enqueue other jobs from this one. */
  readonly jobs: JobClient;
  /** The results of the job's completed children of this job, in no particular order. */
  readonly children: <P, A, R>(
    job: JobDefinition<P, A, R>
  ) => Effect.Effect<readonly A[], JobsUnavailable | InvalidJobResult>;
  /** How many of the job's children failed for good (with `onChildFailure: "ignore"`). */
  readonly failedChildren: Effect.Effect<number, JobsUnavailable>;
}

/** A child of a flow, made with {@link child}. */
export interface FlowChild {
  readonly job: AnyJob;
  readonly payload: unknown;
  readonly key?: string;
  readonly children?: readonly FlowChild[];
  readonly onChildFailure?: "fail" | "ignore";
}

interface CommonEnqueueOptions {
  /**
   * Idempotency key: while a job of the queue with this key is kept (pending, running, or finished
   * within the backend's retention), enqueueing it again adds nothing and returns that job's id.
   * Keys starting with `schedule:` are the backends' own, for the occurrences of cron schedules.
   */
  readonly key?: string;
}

export interface DelayedEnqueueOptions extends CommonEnqueueOptions {
  /** Runs the job no sooner than this. */
  readonly delay?: Duration.Input;
  readonly children?: undefined;
}

export interface FlowEnqueueOptions extends CommonEnqueueOptions {
  /**
   * Makes the job the parent of a flow: it runs once every child is done, and reads their results
   * with `context.children`. Children may have children of their own. A key on the parent gives
   * each child without a key one derived from it, so that a flow enqueued twice adds nothing.
   */
  readonly children: readonly FlowChild[];
  /**
   * What a child that fails for good does to its parent: `fail` it (the default, with
   * {@link ChildJobFailed}), or `ignore` it, the parent running once the other children are done.
   * When the parent fails, its children that have not started are cancelled: the PostgreSQL
   * backend fails them with {@link FlowFailed} in the same transaction as the parent. BullMQ
   * removes them just after, from the failing child's worker, without waiting for it: a sibling
   * may start in between, and a crash of that worker in between leaves the siblings to run. A
   * child already running finishes, and its result is dropped.
   */
  readonly onChildFailure?: "fail" | "ignore";
  readonly delay?: undefined;
}

export type EnqueueOptions = DelayedEnqueueOptions | FlowEnqueueOptions;

export interface ScheduleOptions<P> {
  /** Name of the schedule among the job's: scheduling it again replaces it. */
  readonly name: string;
  /** Five fields, or six with seconds first. */
  readonly cron: string;
  /** IANA time zone of the expression. Defaults to UTC. */
  readonly timezone?: string;
  readonly payload: P;
}

/** The jobs of one plugin. */
export interface JobClient {
  /**
   * Runs these jobs on this host until the calling scope closes (the plugin's, in `enable`). The
   * handlers get the services of the calling fiber. Closing the scope stops taking jobs, waits
   * for the running ones within the backend's grace period, then interrupts them and puts them
   * back in their queue.
   */
  readonly work: <const Jobs extends readonly AnyJob[]>(
    ...jobs: Jobs
  ) => Effect.Effect<void, WorkerAlreadyRunning | RateLimitMismatch | JobsUnavailable, Scope.Scope | JobServices<Jobs>>;
  /** Adds a job, or a flow (see {@link FlowEnqueueOptions}), and returns its id. */
  readonly enqueue: <P, A, R>(
    job: JobDefinition<P, A, R>,
    payload: NoInfer<P>,
    options?: EnqueueOptions
  ) => Effect.Effect<string, JobsUnavailable | InvalidJobPayload>;
  /**
   * Enqueues the job on a cron schedule, from the next occurrence on. A schedule outlives the
   * plugin's scope: it is kept until `unschedule`, and its jobs wait for a worker. While no host
   * enqueues it (the plugin is disabled everywhere), the due occurrence waits and is enqueued once
   * a host is back; the ones after it, missed meanwhile, are skipped.
   */
  readonly schedule: <P, A, R>(
    job: JobDefinition<P, A, R>,
    options: ScheduleOptions<NoInfer<P>>
  ) => Effect.Effect<void, JobsUnavailable | InvalidJobPayload | InvalidSchedule>;
  readonly unschedule: <P, A, R>(job: JobDefinition<P, A, R>, name: string) => Effect.Effect<void, JobsUnavailable>;
  /** The job, while the backend keeps it. */
  readonly get: <P, A, R>(
    job: JobDefinition<P, A, R>,
    id: string
  ) => Effect.Effect<Option.Option<JobInfo<A>>, JobsUnavailable | InvalidJobResult>;
}

export interface JobsShape {
  /**
   * The jobs of the calling plugin, the one its {@link Plugin} service names: a plugin cannot reach
   * another plugin's queues. Its workers stop when the scope closes.
   */
  readonly connect: Effect.Effect<JobClient, never, Plugin | Scope.Scope>;
}

/** Host service that gives plugins their jobs. Plugins list it in `requires`. */
export class Jobs extends Context.Service<Jobs, JobsShape>()("ntplatform/Jobs") {}

/** The calling plugin's jobs, until its scope closes. */
export const connectJobs: Effect.Effect<JobClient, never, Jobs | Plugin | Scope.Scope> = Effect.gen(function* () {
  const jobs = yield* Jobs;
  return yield* jobs.connect;
});

/** What a host holds of a backend. */
export interface JobsBackend {
  readonly jobs: JobsShape;
  /**
   * Stops taking new jobs, for every plugin, at the start of a shutdown. Running jobs go on until
   * their plugin stops.
   */
  readonly halt: Effect.Effect<void>;
}

/** A child of a flow. The payload is checked against the job's schema when the flow is enqueued. */
export function child<P, A, R>(
  job: JobDefinition<P, A, R>,
  payload: NoInfer<P>,
  options: {
    readonly key?: string;
    readonly children?: readonly FlowChild[];
    readonly onChildFailure?: "fail" | "ignore";
  } = {}
): FlowChild {
  return { job, payload, ...options };
}

interface DefinitionFields<P, PI, E> {
  /** Kebab-case, unique among the plugin's jobs: the name of its queue. */
  readonly name: string;
  readonly payload: Schema.Codec<P, PI>;
  /** Attempts in all. Defaults to 3. */
  readonly attempts?: number;
  /** Defaults to exponential, from 1 second. */
  readonly backoff?: Backoff;
  /**
   * How long one attempt may run. Defaults to 5 minutes, at most {@link MAX_DELAY}. The attempt is
   * interrupted at the deadline: a promise only stops if it listens to the signal Effect gives,
   * as in `Effect.tryPromise({ try: signal => fetch(url, { signal }), catch: ... })`.
   */
  readonly timeout?: Duration.Input;
  /** Jobs of this queue one host runs at once. Defaults to 1. */
  readonly concurrency?: number;
  readonly rateLimit?: RateLimit;
  /** Whether a failure of the handler may pass on another attempt. Defaults to always. */
  readonly retryIf?: (error: E) => boolean;
}

/**
 * Declares a job. Its payload, and its result when it has one, are stored as JSON through their
 * schemas (`Schema.toCodecJson`): a `Date` goes through as a string, and comes back as a `Date`.
 *
 * @throws Error when the name is not kebab-case, or a setting is out of range.
 */
export function defineJob<P, PI, A, AI, E = never, R = never>(
  definition: DefinitionFields<P, PI, E> & {
    readonly result: Schema.Codec<A, AI>;
    readonly handler: (payload: P, context: JobContext) => Effect.Effect<A, E, R>;
  }
): JobDefinition<P, A, R>;
export function defineJob<P, PI, E = never, R = never>(
  definition: DefinitionFields<P, PI, E> & {
    readonly result?: undefined;
    readonly handler: (payload: P, context: JobContext) => Effect.Effect<void, E, R>;
  }
): JobDefinition<P, void, R>;
export function defineJob<P, PI, A, AI, E, R>(
  definition: DefinitionFields<P, PI, E> & {
    readonly result?: Schema.Codec<A, AI>;
    readonly handler: (payload: P, context: JobContext) => Effect.Effect<A, E, R>;
  }
): JobDefinition<P, A, R> {
  const { name } = definition;
  if (!isJobName(name)) throw new Error(`Invalid job name "${name}": use kebab-case`);
  const settings = resolveSettings(name, definition);
  // A job without a result stores `null`, and reads it back as `undefined`.
  const result = (definition.result ?? NoResult) as Schema.Codec<A, unknown>;
  const decodePayload = Schema.decodeUnknownEffect(Schema.toCodecJson(definition.payload));
  const encodeResult = Schema.encodeUnknownEffect(Schema.toCodecJson(result));
  const retryIf = definition.retryIf;
  return {
    name,
    payload: definition.payload,
    result,
    settings,
    process: (payload, context) =>
      decodePayload(payload).pipe(
        Effect.mapError(() => new InvalidJobPayload({ job: name })),
        Effect.flatMap(decoded =>
          definition.handler(decoded, context).pipe(
            Effect.timeoutOrElse({
              duration: settings.timeout,
              orElse: () => Effect.fail(new JobTimeout({ job: name })),
            })
          )
        ),
        Effect.flatMap(value =>
          encodeResult(value).pipe(
            Effect.map(encoded => encoded as Json),
            Effect.mapError(() => new InvalidJobResult({ job: name }))
          )
        )
      ),
    isRetryable: error => {
      if (error instanceof InvalidJobPayload || error instanceof InvalidJobResult) return false;
      if (error instanceof JobTimeout || error instanceof JobInterrupted || retryIf === undefined) return true;
      // Anything else came from the handler, whose failures are its `E`.
      return retryIf(error as E);
    },
  };
}

/** The result schema of a job that returns nothing: its JSON codec stores `null`. */
const NoResult = Schema.Void;

function resolveSettings(
  name: string,
  definition: Pick<
    DefinitionFields<unknown, unknown, unknown>,
    "attempts" | "backoff" | "timeout" | "concurrency" | "rateLimit"
  >
): JobSettings {
  const invalid = (setting: string) => new Error(`Invalid ${setting} of job "${name}"`);
  const positiveInteger = (value: number | undefined, fallback: number, setting: string) => {
    const resolved = value ?? fallback;
    if (!Number.isSafeInteger(resolved) || resolved < 1) throw invalid(setting);
    return resolved;
  };
  const positiveDuration = (value: Duration.Input, setting: string) => {
    const duration = Duration.fromInput(value);
    if (
      Option.isNone(duration) ||
      !Duration.isPositive(duration.value) ||
      Duration.isGreaterThan(duration.value, MAX_DELAY)
    ) {
      throw invalid(setting);
    }
    return duration.value;
  };
  const backoffType = definition.backoff?.type ?? "exponential";
  if (backoffType !== "exponential" && backoffType !== "fixed") throw invalid("backoff");
  const delay = positiveDuration(definition.backoff?.delay ?? "1 second", "backoff");
  const maxDelay = positiveDuration(definition.backoff?.maxDelay ?? "1 hour", "backoff");
  if (Duration.isLessThan(maxDelay, delay)) throw invalid("backoff");
  const { rateLimit } = definition;
  const limitKey = rateLimit?.key ?? name;
  if (!isJobName(limitKey)) throw invalid("rate limit");
  return {
    attempts: positiveInteger(definition.attempts, 3, "attempts"),
    backoff: { type: backoffType, delay, maxDelay },
    timeout: positiveDuration(definition.timeout ?? "5 minutes", "timeout"),
    concurrency: positiveInteger(definition.concurrency, 1, "concurrency"),
    ...(rateLimit === undefined
      ? {}
      : {
          rateLimit: {
            key: limitKey,
            limit: positiveInteger(rateLimit.limit, 1, "rate limit"),
            interval: positiveDuration(rateLimit.interval, "rate limit"),
          },
        }),
  };
}

/** A flow node, its payload encoded: what a backend stores. */
export interface EncodedFlowNode {
  readonly job: AnyJob;
  readonly payload: Json;
  readonly key?: string;
  readonly children: readonly EncodedFlowNode[];
  readonly onChildFailure: "fail" | "ignore";
}

/** For backends: the payload as stored, or {@link InvalidJobPayload}. */
export function encodePayload<P, A, R>(
  job: JobDefinition<P, A, R>,
  payload: unknown
): Effect.Effect<Json, InvalidJobPayload> {
  return Schema.encodeUnknownEffect(Schema.toCodecJson(job.payload))(payload).pipe(
    Effect.map(encoded => encoded as Json),
    Effect.mapError(() => new InvalidJobPayload({ job: job.name }))
  );
}

/** For backends: a stored result, decoded with its job's schema. */
export function decodeResult<P, A, R>(
  job: JobDefinition<P, A, R>,
  result: unknown
): Effect.Effect<A, InvalidJobResult> {
  return Schema.decodeUnknownEffect(Schema.toCodecJson(job.result))(result).pipe(
    Effect.mapError(() => new InvalidJobResult({ job: job.name }))
  );
}

/** A flow node and its children, encoded; `key` is the node's own, or the one derived for it. */
function encodeNode(each: FlowChild, key: string | undefined): Effect.Effect<EncodedFlowNode, InvalidJobPayload> {
  return Effect.gen(function* () {
    const encoded = yield* encodePayload(each.job, each.payload);
    const children = yield* Effect.forEach(each.children ?? [], (item, index) =>
      encodeNode(item, item.key ?? (key === undefined ? undefined : `${key}/${index}`))
    );
    return {
      job: each.job,
      payload: encoded,
      ...(key === undefined ? {} : { key }),
      children,
      onChildFailure: each.onChildFailure ?? "fail",
    };
  });
}

/**
 * For backends: the flow rooted at the job, every payload encoded and every key resolved. A
 * child without a key gets its parent's key followed by `/` and its position, when the parent has
 * one.
 */
export function encodeFlow<P, A, R>(
  job: JobDefinition<P, A, R>,
  payload: unknown,
  options: EnqueueOptions = {}
): Effect.Effect<EncodedFlowNode, InvalidJobPayload> {
  return encodeNode(
    {
      job,
      payload,
      ...(options.key === undefined ? {} : { key: options.key }),
      ...(options.children === undefined ? {} : { children: options.children }),
      ...(options.children === undefined || options.onChildFailure === undefined
        ? {}
        : { onChildFailure: options.onChildFailure }),
    },
    options.key
  );
}

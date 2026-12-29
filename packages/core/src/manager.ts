/**
 * Plugin registry and lifecycle.
 *
 * Plugins can be registered, replaced and unregistered while the host runs. Enabling runs the
 * plugin's `enable` Effect in a scope of its own. The plugin sees the host runtime (the
 * References of the fiber that made the manager: config, logger, tracer, clock, plus the ones the
 * host lists in `references`; never its services), the host services
 * and provider services it requires, and its own `Plugin` service; nothing from the caller.
 * Disabling closes that scope, which releases everything the plugin acquired in reverse order. A
 * plugin whose required services are not available waits for them, and starts as soon as they are.
 *
 * Lifecycle operations run one at a time and are never cancelled halfway. An interrupted caller
 * only stops waiting on the `enable` that is running, which the manager then cleans up on its own;
 * the plugins after it are left untouched. `replace` is not interruptible at all. Releases always
 * complete, bounded by `disableTimeout`; a release that takes longer goes on in the background, and
 * the manager waits for it (once, bounded again) before reusing the plugin or its providers.
 *
 * Stopping the host (`halt`, `disableAll`, `close`) is bounded by `shutdownTimeout`, from its first
 * call: the operation that runs stops waiting on its `enable` or migrations at once, as for an
 * interrupted caller, the migrations that run are cancelled (see {@link PluginMigrator}), and the
 * releases share what is left of the budget, in parallel where the services between plugins allow.
 * Starting the plugins that wait for a provider happens inside the operation that enabled it, so
 * one operation may run several `enable`s in a row.
 *
 * Never call the manager from a plugin's `enable` or finalizers: the operation would wait on the
 * one that is running it.
 *
 * @module
 */
import { isAbsolute } from "node:path";
import {
  Plugin,
  isPluginId,
  pluginAuthorizationProblem,
  pluginSchemaName,
  type Logger,
  type PluginDefinition,
  type PluginRole,
} from "@neotamia/ntplatform-sdk";

/** What a plugin declares for authorization: the subjects it owns and the roles it offers on them. */
export interface PluginDeclaration {
  readonly subjects: readonly string[];
  readonly roles: readonly PluginRole[];
}
import {
  Cause,
  Clock,
  ConfigProvider,
  Console,
  Context,
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Logger as EffectLogger,
  Option,
  Random,
  References,
  Scope,
  Semaphore,
  Supervisor,
  Tracer,
} from "effect";
import { errorType, withoutErrors } from "./error-type";
import { MigrationFailed, MigrationLocked, PluginMigrator } from "./migrator";

export type PluginState = "registered" | "migrating" | "enabling" | "enabled" | "waiting" | "disabled" | "failed";

/** Why a plugin is `failed`. */
export type FailureReason =
  /** `enable` failed or died. */
  | "error"
  /** `enable` did not finish within `enableTimeout`. */
  | "timeout"
  /**
   * The caller was interrupted, or the host started to stop, while `enable` or the migrations were
   * running. `enableAll` and `retryFailed` retry it.
   */
  | "interrupted"
  /** `enable` did not return a `Context` with every service the plugin lists in `provides`. */
  | "contract"
  /** The plugin requires, directly or not, a service that only it can bring. */
  | "cycle"
  /** The plugin's migrations failed, or the host has no migrator to run them. */
  | "migration"
  /**
   * Another host was still migrating the plugin when the wait for it ran out. `enableAll` and
   * `retryFailed` retry it.
   */
  | "locked"
  /**
   * The migrations outlived `migrationTimeout`. They go on in the background (only a shutdown
   * cancels them); `enableAll` and `retryFailed` retry the plugin, which then waits for them.
   */
  | "pending";

/**
 * Failures that `enableAll` and `retryFailed` retry, because they say nothing about the plugin
 * itself.
 */
export const RETRYABLE: ReadonlySet<FailureReason> = new Set(["interrupted", "locked", "pending"]);

export interface PluginFailure {
  readonly reason: FailureReason;
  /**
   * What happened, as the host words it: never the text of what the plugin threw, which may carry
   * a path, a secret or user data. A plugin that wants to explain a failure logs it itself.
   */
  readonly message: string;
  /**
   * Always true: says that `message` is the host's own text. A host from before it put the text
   * of what the plugin threw in the message of `error` and `migration` failures.
   */
  readonly hostMessage: true;
  /**
   * The type of what the plugin's code failed with (see {@link errorType}), when it failed with an
   * error: `enable`'s for `error`, the migrator's for `migration`.
   */
  readonly errorType?: string;
}

export interface PluginStatus {
  readonly id: string;
  readonly name: string;
  readonly state: PluginState;
  /** Set when the plugin is `failed`. */
  readonly failure?: PluginFailure;
  /** Set when the plugin is `waiting`: the required services that are not available right now. */
  readonly waitingFor?: readonly string[];
  /** Set when a `waiting` plugin was running until this provider was disabled or unregistered. */
  readonly suspendedBy?: string;
}

export class UnknownPlugin extends Data.TaggedError("UnknownPlugin")<{ readonly id: string }> {
  override get message(): string {
    return `Unknown plugin "${this.id}"`;
  }
}

export class DuplicatePlugin extends Data.TaggedError("DuplicatePlugin")<{ readonly id: string }> {
  override get message(): string {
    return `Plugin "${this.id}" is already registered`;
  }
}

export class InvalidPlugin extends Data.TaggedError("InvalidPlugin")<{ readonly id: string; readonly reason: string }> {
  override get message(): string {
    return `Invalid plugin "${this.id}": ${this.reason}`;
  }
}

export class ServiceConflict extends Data.TaggedError("ServiceConflict")<{
  readonly service: string;
  readonly providedBy: string;
  readonly plugin: string;
}> {
  override get message(): string {
    return `"${this.plugin}" provides "${this.service}", which "${this.providedBy}" already provides`;
  }
}

/**
 * The new version of a running plugin did not start (it failed, or it waits for services).
 * `current` tells which definition the manager holds now: the previous one, put back, and
 * `restored` tells whether it runs again; or the new one, kept while its migrations still run.
 */
export class ReplaceFailed extends Data.TaggedError("ReplaceFailed")<{
  readonly id: string;
  /**
   * The host's own text: the new version's failure message (never what its code threw, see
   * {@link PluginFailure.message}), or the services it waits for.
   */
  readonly reason: string;
  readonly restored: boolean;
  /**
   * The definition the manager holds now: the previous one, or the new one when it must not be
   * rolled back (its migrations are still running).
   */
  readonly current: "previous" | "new";
  /** Why the new version failed, when it failed rather than waited for a service. */
  readonly failure?: FailureReason;
  /** The type of what the new version's code failed with, as {@link PluginFailure.errorType}. */
  readonly errorType?: string;
}> {
  override get message(): string {
    const outcome =
      this.current === "new"
        ? "the new version stays in place until its migrations finish"
        : this.restored
          ? "the previous version runs again"
          : "the previous version did not restart either";
    return `The new version of "${this.id}" did not start (${this.reason}); ${outcome}`;
  }
}

export interface PluginManagerOptions<HostServices = never> {
  /**
   * Services the host gives every plugin that lists them in `requires` (HTTP mount point, database,
   * ...). No plugin can provide a service the host already provides.
   */
  readonly services?: Context.Context<HostServices>;
  /**
   * The plugin the host's records say owns a subject (its authentication backend stores who
   * claimed it first), or `undefined`. A plugin that claims a subject recorded for another one is
   * refused, whichever registers first. Without records, the first plugin to register owns it, and
   * the subject is reported as contested (`contestedSubjects`) once another one claims it.
   */
  readonly subjectOwner?: (subject: string) => string | undefined;
  /**
   * Called after each `register`, `replace` and `unregister`, whether it succeeded or not (a
   * refused plugin may have contested a subject): what plugins declare may have changed. The host
   * stores the plugins' roles again then, instead of waiting for its next periodic sync.
   */
  readonly onRegistryChange?: () => void;
  /**
   * Logger of each plugin. Defaults to JSON lines on the console, where an `Error` among the
   * fields, tagged or not, is written as `{ errorType }` (see `withoutErrors`), and the host's
   * fields (`time`, `level`, `plugin`, `message`) win over the plugin's. A host that gives its own
   * logger gets the plugin's fields as they are: it must pass them through `withoutErrors` itself.
   */
  readonly logger?: (pluginId: string) => Logger;
  /** How long `enable` may run before the plugin fails. Defaults to 10 seconds. */
  readonly enableTimeout?: Duration.Input;
  /**
   * How long releasing a plugin may take before the manager moves on and lets the release finish
   * in the background. Defaults to 10 seconds.
   */
  readonly disableTimeout?: Duration.Input;
  /**
   * Extra References of the host that plugins inherit, on top of the runtime ones (config
   * provider, tracer, clock, console, random, loggers and log levels). They are read from the
   * fiber that makes the manager, so provide them around it (with `Layer.provide`).
   */
  readonly references?: readonly Context.Key<never, unknown>[];
  /**
   * How long a plugin's migrations may run before the plugin fails as `pending`. Past the timeout
   * they finish in the background, and the next enable of the plugin waits for them, at most
   * `disableTimeout` (the migrator's own lock covers the rest). Only a shutdown cancels them.
   * Defaults to 5 minutes.
   */
  readonly migrationTimeout?: Duration.Input;
  /**
   * How long stopping every plugin may take in all, counted from the first `halt`, `disableAll` or
   * `close` of the shutdown: the wait for the operation that runs, then the releases. A release
   * still running at the deadline goes on in the background, as past `disableTimeout`. Defaults to
   * 15 seconds.
   */
  readonly shutdownTimeout?: Duration.Input;
}

export interface EnableOptions {
  /**
   * For a start the host decides on its own (the plugin loader's): checked under the manager's
   * lock, it leaves a plugin disabled explicitly as it is, and starts nothing while the host stops
   * (after `disableAll` or `halt`, until `enableAll` or an `enable` without this option). It does
   * not count as the host running again: `retryFailed` stays off.
   */
  readonly unlessDisabled?: boolean;
}

export interface RetryFailedOptions {
  /** Only these plugins. Defaults to every plugin. */
  readonly ids?: readonly string[];
  /**
   * Only failures at least this old, so that a plugin someone else just tried again (an admin, a
   * loader, another retry) is not tried twice in a row. Defaults to 0.
   */
  readonly olderThan?: Duration.Input;
  /**
   * Each retry of a plugin that fails again doubles `olderThan` for it, up to `max`, until it
   * starts or is disabled. Without it, `olderThan` stays as it is.
   */
  readonly backoff?: { readonly max: Duration.Input };
  /**
   * How long a retried plugin's migrations may run before it fails as `pending` again; they go on
   * in the background, and the next retry waits for them to end. It also bounds the migrator's
   * wait for another host's lock (half of it, for the Drizzle migrator), so that a retry never
   * holds the manager long. Defaults to 10 seconds, or the manager's `migrationTimeout` if shorter.
   */
  readonly migrationTimeout?: Duration.Input;
}

export interface PluginManagerShape {
  readonly list: Effect.Effect<readonly PluginStatus[]>;
  /**
   * What registered plugins declare for authorization (`definePlugin({ subjects, roles })`), by
   * plugin id, for the host's authentication backend. A plugin that declares neither is left out.
   */
  readonly declarations: Effect.Effect<ReadonlyMap<string, PluginDeclaration>>;
  /**
   * Subjects a registered plugin owns with no owner on record while another plugin, refused for
   * it, still claims them: neither should be trusted with the subject until one of them goes. A
   * claim ends when its plugin registers, tries again without it, is unregistered, or is withdrawn
   * (its package went away: see `withdrawClaims`). A refused `replace` claims nothing. A subject
   * also stops being contested once a record names its owner, or once no registered plugin owns it.
   */
  readonly contestedSubjects: Effect.Effect<ReadonlySet<string>>;
  /** Forgets what a plugin that could not register claimed: its package was removed or fixed. */
  readonly withdrawClaims: (id: string) => Effect.Effect<void>;
  /**
   * The plugin's status. Its `failure` is the manager's own object, returned as is until the
   * plugin changes state, and each failure is a new one: a caller tells one failure from the next
   * by identity (the plugin loader does, to see that the plugin was started meanwhile).
   */
  readonly status: (id: string) => Effect.Effect<PluginStatus, UnknownPlugin>;
  /** Adds a plugin in the `registered` state. */
  readonly register: (
    definition: PluginDefinition
  ) => Effect.Effect<PluginStatus, DuplicatePlugin | InvalidPlugin | ServiceConflict>;
  /**
   * Swaps the definition of a registered plugin (an upgrade), keeping whether it was disabled
   * explicitly. The new definition is validated before anything stops, and may not drop a
   * service another plugin requires. A running plugin is restarted with it; if the new version
   * does not start, the previous one is put back and restarted, and the operation fails with
   * `ReplaceFailed`. Never interruptible.
   *
   * The new version's migrations run before its `enable`, and a failure in them rolls back too.
   * Migrations that outlive `migrationTimeout` are waited for, once more as long: the new version
   * goes on if they apply. Past that, the plugin stays on the new version, failed as `pending`.
   * Migrations only go forward: after a rollback that follows migrations that succeeded, the
   * previous version runs on the new schema, which must therefore stay compatible with it.
   */
  readonly replace: (
    id: string,
    definition: PluginDefinition
  ) => Effect.Effect<PluginStatus, UnknownPlugin | InvalidPlugin | ServiceConflict | ReplaceFailed>;
  /** Disables a plugin (its dependents wait for a new provider), then forgets it. */
  readonly unregister: (id: string) => Effect.Effect<void, UnknownPlugin>;
  /**
   * Enables a plugin, or makes it wait for the services it requires. A failure is reported in the
   * returned status, not as an error. Enabling a provider also starts the plugins waiting for it.
   */
  readonly enable: (id: string, options?: EnableOptions) => Effect.Effect<PluginStatus, UnknownPlugin>;
  /** Disables a plugin until it is enabled again. Its dependents wait for a provider. */
  readonly disable: (id: string) => Effect.Effect<PluginStatus, UnknownPlugin>;
  /**
   * Enables every plugin that was not disabled explicitly, providers before the plugins that
   * require them. Plugins that failed are skipped, except the ones whose enable was interrupted.
   */
  readonly enableAll: Effect.Effect<void>;
  /**
   * Enables again the plugins that failed for a reason that may pass (`interrupted`, `locked`,
   * `pending`), then the plugins waiting for them, and returns the ids it tried. A plugin disabled
   * explicitly is never retried, nor one whose migrations still run on this host (logged once:
   * migrations that never end keep the plugin out of the retries until the host restarts), and
   * nothing else is enabled.
   * After `disableAll`, it does nothing until `enableAll` or `enable` runs: a retry never restarts
   * a plugin while the host stops. When no plugin is due, it returns at
   * once, without waiting for the operation that runs. Once the manager is closed it does nothing.
   * `retryFailedPlugins` calls it periodically.
   */
  readonly retryFailed: (options?: RetryFailedOptions) => Effect.Effect<readonly string[]>;
  /**
   * Starts the shutdown, without waiting for the operation that runs: that operation stops waiting
   * on the `enable` or the migrations of its plugin, which fails as `interrupted`; every migration
   * that runs is cancelled; and no operation starts a plugin any more, until `close`. The
   * `shutdownTimeout` budget starts now. `disableAll` and `close` start it too: a host calls `halt`
   * first when something else must stop before the plugins (a watcher that calls the manager).
   */
  readonly halt: Effect.Effect<void>;
  /**
   * Stops every plugin, dependents first, without recording it as an explicit disable, within
   * `shutdownTimeout` (see `halt`, which it starts: until it ends, no operation starts a plugin).
   * Plugins that do not depend on each other stop in parallel. Until the next `enableAll` or
   * `enable`, `retryFailed` starts nothing.
   */
  readonly disableAll: Effect.Effect<void>;
  /**
   * `disableAll`, waits for background releases and cancelled migrations (within the same
   * budget), then refuses any further operation (they die). Closing again does nothing.
   */
  readonly close: Effect.Effect<void>;
}

export class PluginManager extends Context.Service<PluginManager, PluginManagerShape>()("ntplatform/PluginManager") {
  /**
   * The manager is closed (every plugin stopped) when the layer is released. Provide a
   * {@link PluginMigrator} to this layer when plugins declare migrations.
   */
  static layer<HostServices = never>(options: PluginManagerOptions<HostServices> = {}): Layer.Layer<PluginManager> {
    return Layer.effect(
      PluginManager,
      Effect.acquireRelease(makePluginManager(options), manager => manager.close)
    );
  }
}

interface Entry {
  definition: PluginDefinition;
  readonly log: Logger;
  state: PluginState;
  /** False once disabled explicitly: `enableAll` and provider returns leave the plugin off. */
  wanted: boolean;
  failure?: PluginFailure;
  /** When the plugin failed, by the manager's monotonic clock: `retryFailed` leaves recent failures. */
  failedAt?: number;
  /** Retries in a row that failed again, for `retryFailed`'s backoff. Reset once it runs or stops. */
  retries?: number;
  /** `retryFailed` logged that it leaves the plugin while its migrations run; cleared on a change. */
  skipReported?: true;
  suspendedBy?: string;
  scope?: Scope.Closeable;
  provided?: Context.Context<never>;
}

/** A release, or the cleanup of an abandoned `enable`, that may outlive the operation. */
interface Cleanup {
  readonly pluginId: string;
  /** Service keys the plugin required: its providers wait for this cleanup before releasing. */
  readonly requires: readonly string[];
  readonly fiber: Fiber.Fiber<unknown, unknown>;
  /** Waited for `disableTimeout` once already: later operations no longer wait for it. */
  expired: boolean;
  /** Set for migrations still running: `replace` waits for their outcome before deciding. */
  readonly migration?: true;
}

/** State shared by the steps of one lifecycle operation. */
interface Operation {
  /** Restores the caller's interruptibility, around the waits on a plugin's `enable` only. */
  readonly restore: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  /** Set once the caller was interrupted: the remaining plugins are left as they are. */
  interrupted: boolean;
  /** Replaces `migrationTimeout` for the migrations of this operation (a retry's). */
  migrationTimeout?: Duration.Duration;
  /** Set once this operation started migrations: they may have committed, even if cancelled. */
  migrated?: true;
}

/** References of the host runtime that every plugin inherits. */
const RUNTIME_REFERENCES = [
  ConfigProvider.ConfigProvider,
  Tracer.Tracer,
  Clock.Clock,
  Console.Console,
  Random.Random,
  EffectLogger.CurrentLoggers,
  References.MinimumLogLevel,
  References.CurrentLogLevel,
  References.UnhandledLogLevel,
  References.TracerEnabled,
  References.TracerTimingEnabled,
] as const;

/** A wait that the start of a shutdown cut short. */
const HALTED = "halted" as const;

/** For operations that must not be cut short by their caller. */
const uninterrupted = (): Operation => ({ restore: effect => effect, interrupted: false });

/** Keys a plugin may list in `requires` but that are never looked up as services. */
const IMPLICIT_SERVICES: ReadonlySet<string> = new Set([Plugin.key, Scope.Scope.key]);

/** A captured plugin context also runs HTTP requests and job attempts as roots with their own error handling. */
function pluginSupervisor(log: Logger): Supervisor.Supervisor {
  const forks = new WeakSet<Fiber.Fiber<unknown, unknown>>();
  return {
    onStart(fiber, parent) {
      if (parent !== undefined) forks.add(fiber);
    },
    onBlock() {},
    onUnblock() {},
    onEnd(fiber, exit) {
      if (Exit.isSuccess(exit) || !forks.has(fiber) || Cause.hasInterruptsOnly(exit.cause)) return;
      // Effect runs supervisor hooks synchronously. Keep plugin data and user loggers out of that path.
      queueMicrotask(() => {
        try {
          log.error("plugin fiber failed", { errorType: errorType(Cause.squash(exit.cause)) });
        } catch {
          // A failing logger must not turn a background failure into an uncaught exception.
        }
      });
    },
  };
}

export const makePluginManager = <HostServices = never>(
  options: PluginManagerOptions<HostServices> = {}
): Effect.Effect<PluginManagerShape> =>
  Effect.gen(function* () {
    // `Context` is contravariant: once stored, these are only looked up by key.
    const hostServices: Context.Context<never> = options.services ?? Context.empty();
    // Only the References of the fiber making the manager (config, logger, tracer, clock), never
    // its services: a plugin reaches nothing it does not list in `requires`.
    const runtime: Context.Context<never> = Context.pick(
      ...RUNTIME_REFERENCES,
      ...(options.references ?? [])
    )(yield* Effect.context<never>());
    const entries = new Map<string, Entry>();
    /** Tells the host that what plugins declare may have changed (see `onRegistryChange`). */
    const registryChanged = Effect.sync(() => options.onRegistryChange?.());
    /** What each plugin refused for a subject claimed, by plugin id (see `contestedSubjects`). */
    const claims = new Map<string, Set<string>>();
    /** Whether a registered plugin owns `subject`. */
    const ownedByRegistered = (subject: string) =>
      [...entries.values()].some(entry => entry.definition.subjects?.includes(subject));
    const cleanups = new Set<Cleanup>();
    const lock = yield* Semaphore.make(1);
    const enableTimeout = Duration.fromInputUnsafe(options.enableTimeout ?? "10 seconds");
    const disableTimeout = Duration.fromInputUnsafe(options.disableTimeout ?? "10 seconds");
    const migrationTimeout = Duration.fromInputUnsafe(options.migrationTimeout ?? "5 minutes");
    const shutdownTimeout = Duration.toMillis(Duration.fromInputUnsafe(options.shutdownTimeout ?? "15 seconds"));
    const logger = options.logger ?? consoleLogger;
    const migrator = yield* Effect.serviceOption(PluginMigrator);
    const clock = yield* Clock.Clock;
    /** Milliseconds on the monotonic clock: a wall-clock change does not age or rejuvenate failures. */
    const elapsedMillis = () => Number(clock.monotonicTimeNanosUnsafe() / 1_000_000n);
    let closed = false;
    /** Set by `disableAll`, cleared by `enableAll` or `enable`: `retryFailed` starts nothing in between. */
    let stopping = false;
    /**
     * The shutdown under way, from `halt`, `disableAll` or `close` until the last `disableAll` that
     * runs ends (never, once `halt` was called). `final`: started by `halt`, it lasts until `close`.
     */
    let shutdown: { readonly deadline: number; final: boolean } | undefined;
    /** `disableAll` and `close` calls under way: the shutdown ends with the last one. */
    let stops = 0;
    /** Completed when a shutdown starts, and replaced when it ends: waits race against it. */
    let halted = Deferred.makeUnsafe<void>();
    const halting = () => shutdown !== undefined;
    /** Milliseconds left before the shutdown deadline. */
    const remaining = () => (shutdown === undefined ? Infinity : Math.max(0, shutdown.deadline - elapsedMillis()));

    /**
     * Waits for `effect`, at most `timeout`, and once a shutdown starts no longer than its deadline,
     * even for a wait that began before. `None`: it took longer.
     */
    const within = <A, E>(
      effect: Effect.Effect<A, E>,
      timeout: Duration.Duration
    ): Effect.Effect<Option.Option<A>, E> =>
      Effect.suspend(() => {
        const signal = halted;
        const deadline = Deferred.await(signal).pipe(
          Effect.andThen(Effect.suspend(() => Effect.sleep(Duration.millis(remaining())))),
          Effect.as(Option.none<A>())
        );
        return Effect.raceFirst(Effect.timeoutOption(effect, timeout), deadline);
      });

    /** {@link within}, but the wait ends as soon as a shutdown starts, with {@link HALTED}. */
    const untilHalt = <A, E>(
      effect: Effect.Effect<A, E>,
      timeout: Duration.Duration
    ): Effect.Effect<Option.Option<A> | typeof HALTED, E> =>
      Effect.suspend(() => {
        const signal = halted;
        return Effect.raceFirst(Effect.timeoutOption(effect, timeout), Deferred.await(signal).pipe(Effect.as(HALTED)));
      });

    /**
     * One operation at a time, never cancelled halfway (see the module documentation). Once the
     * manager is closed, the operation dies, or runs `whenClosed` instead.
     */
    const serialized = <A, E>(
      operation: (op: Operation) => Effect.Effect<A, E>,
      whenClosed: Effect.Effect<A, E> = Effect.die(new Error("The plugin manager is closed"))
    ): Effect.Effect<A, E> =>
      lock.withPermits(1)(
        Effect.uninterruptibleMask(restore => (closed ? whenClosed : operation({ restore, interrupted: false })))
      );

    /** Runs an effect with the host runtime only, never the caller's context. */
    const inRuntime = <A, E>(effect: Effect.Effect<A, E>) =>
      effect.pipe(Effect.updateContext((_caller: Context.Context<never>) => runtime));

    const provides = (entry: Entry, key: string) => entry.definition.provides.some(service => service.key === key);
    const providerOf = (key: string, except?: Entry) =>
      [...entries.values()].find(entry => entry !== except && provides(entry, key));
    const enabledProvider = (key: string) =>
      [...entries.values()].find(entry => entry.state === "enabled" && provides(entry, key));
    const requiredServices = (entry: Entry) =>
      entry.definition.requires.filter(({ key }) => !IMPLICIT_SERVICES.has(key));
    const requiredKeys = (entry: Entry) => requiredServices(entry).map(({ key }) => key);
    const missingServices = (entry: Entry) =>
      requiredKeys(entry).filter(key => !holds(hostServices, key) && enabledProvider(key) === undefined);
    /** Whether this host still runs the plugin's migrations (possibly abandoned by a timeout). */
    const migratingHere = (entry: Entry) =>
      [...cleanups].some(cleanup => cleanup.migration && cleanup.pluginId === entry.definition.id);
    const dependentsOf = (provider: Entry) =>
      [...entries.values()].filter(entry => requiredKeys(entry).some(key => provides(provider, key)));

    const toStatus = (entry: Entry): PluginStatus => {
      const { definition, state, failure, suspendedBy } = entry;
      return {
        id: definition.id,
        name: definition.name,
        state,
        ...(failure === undefined ? {} : { failure }),
        ...(state === "waiting" ? { waitingFor: missingServices(entry) } : {}),
        ...(suspendedBy === undefined ? {} : { suspendedBy }),
      };
    };

    // Looked up when the operation runs, so `register(p)` then `enable(p.id)` composes.
    const find = (id: string): Effect.Effect<Entry, UnknownPlugin> =>
      Effect.suspend(() => {
        const entry = entries.get(id);
        return entry ? Effect.succeed(entry) : Effect.fail(new UnknownPlugin({ id }));
      });

    const setState = (
      entry: Entry,
      state: PluginState,
      details: { failure?: PluginFailure; suspendedBy?: string } = {}
    ) => {
      entry.state = state;
      if (state === "enabled" || state === "disabled" || state === "registered") delete entry.retries;
      delete entry.failure;
      delete entry.failedAt;
      delete entry.skipReported;
      delete entry.suspendedBy;
      Object.assign(entry, details);
    };

    /** `message` is the host's own text; the plugin's error only shows through its `type`. */
    const fail = (entry: Entry, reason: FailureReason, message: string, type?: string) => {
      const failure = {
        reason,
        message,
        hostMessage: true as const,
        ...(type === undefined ? {} : { errorType: type }),
      };
      setState(entry, "failed", { failure });
      entry.failedAt = elapsedMillis();
      entry.log.error("plugin failed", { reason, detail: message, ...(type === undefined ? {} : { errorType: type }) });
    };

    /**
     * The host runtime, the services the plugin requires, then its own `Plugin` service last, so
     * a provider can neither leak other services nor replace the plugin's identity.
     */
    const contextFor = (entry: Entry): Context.Context<Plugin> => {
      let context: Context.Context<never> = runtime;
      for (const service of requiredServices(entry)) {
        const source = holds(hostServices, service.key) ? hostServices : enabledProvider(service.key)?.provided;
        if (source) context = Context.merge(context, Context.pick(service)(source));
      }
      const current = Context.get(context, Supervisor.Supervisor);
      const observer = pluginSupervisor(entry.log);
      context = Context.add(context, Supervisor.Supervisor, current ? Supervisor.combine(current, observer) : observer);
      return Context.add(context, Plugin, { id: entry.definition.id, log: entry.log });
    };

    /** Plugin ids of a dependency cycle through `entry`, if its required services lead back to it. */
    const cycleThrough = (entry: Entry): readonly string[] | undefined => {
      const explored = new Set<Entry>();
      const visit = (current: Entry, path: readonly string[]): readonly string[] | undefined => {
        for (const key of requiredKeys(current)) {
          if (holds(hostServices, key)) continue;
          const provider = providerOf(key);
          if (!provider) continue;
          if (provider === entry) return [...path, entry.definition.id];
          if (explored.has(provider)) continue;
          explored.add(provider);
          const cycle = visit(provider, [...path, provider.definition.id]);
          if (cycle) return cycle;
        }
        return undefined;
      };
      return visit(entry, [entry.definition.id]);
    };

    /** Providers before the plugins that require them, registration order otherwise. */
    const ordered = (): Entry[] => {
      const order: Entry[] = [];
      const visited = new Set<Entry>();
      const visit = (entry: Entry) => {
        if (visited.has(entry)) return;
        visited.add(entry);
        for (const key of requiredKeys(entry)) {
          const provider = providerOf(key);
          if (provider) visit(provider);
        }
        order.push(entry);
      };
      for (const entry of entries.values()) visit(entry);
      return order;
    };

    /** Starts a cleanup in the background, tracked until it ends (even if its plugin is forgotten). */
    const startCleanup = (entry: Entry, effect: Effect.Effect<unknown, unknown>, kind?: { readonly migration: true }) =>
      Effect.gen(function* () {
        // `forkDetach` never starts the fiber synchronously: the record is in the set before the
        // cleanup can end and remove it.
        const fiber = yield* Effect.forkDetach(inRuntime(effect));
        const cleanup: Cleanup = {
          pluginId: entry.definition.id,
          requires: requiredKeys(entry),
          fiber,
          expired: false,
          ...kind,
        };
        cleanups.add(cleanup);
        // Removed on the fiber's exit, not from inside its effect: a fiber interrupted before it
        // started never runs its effect, so an `ensuring` there would never run and the record
        // would stay in the set forever. The observer also fires at once on a fiber already done.
        fiber.addObserver(() => cleanups.delete(cleanup));
        return cleanup;
      });

    /**
     * Waits for the cleanups that match, in parallel and at most `disableTimeout` in total. A
     * cleanup that outlives that wait is marked expired and never waited for again. With
     * `untilHalt`, for a plugin about to start, the wait ends as soon as a shutdown starts: the
     * plugin will not start, and the shutdown needs the time.
     */
    const awaitCleanups = (match: (cleanup: Cleanup) => boolean, log: Logger, until?: { readonly untilHalt: true }) =>
      Effect.gen(function* () {
        const pending = [...cleanups].filter(cleanup => !cleanup.expired && match(cleanup));
        if (pending.length === 0) return;
        const all = Effect.forEach(pending, cleanup => Fiber.await(cleanup.fiber), {
          concurrency: "unbounded",
          discard: true,
        });
        const done = until?.untilHalt ? yield* untilHalt(all, disableTimeout) : yield* within(all, disableTimeout);
        if (done === HALTED) return;
        if (Option.isNone(done)) {
          for (const cleanup of pending) cleanup.expired = true;
          log.warn("an earlier release is still running in the background", {
            plugins: [...new Set(pending.map(cleanup => cleanup.pluginId))],
          });
        }
      });

    /**
     * Closes a plugin scope in the host runtime, waiting at most `disableTimeout` (and no later than
     * the shutdown deadline): a release that dies is logged, one that hangs goes on in the
     * background, and the manager moves on either way. Never interruptible, so a shutdown driven by
     * an interrupted fiber still waits.
     */
    const release = (entry: Entry, scope: Scope.Closeable, exit: Exit.Exit<unknown, unknown>) =>
      Effect.gen(function* () {
        const cleanup = yield* startCleanup(entry, Scope.close(scope, exit));
        const outcome = yield* within(Fiber.await(cleanup.fiber), disableTimeout);
        if (Option.isNone(outcome)) {
          entry.log.error("plugin release still running in the background", {
            timeout: Duration.format(disableTimeout),
          });
        } else if (Exit.isFailure(outcome.value)) {
          entry.log.error("plugin release failed", { errorType: errorType(Cause.squash(outcome.value.cause)) });
        }
      });

    /**
     * Runs the plugin's migrations, if it declares any, in the `migrating` state and in the host
     * runtime. They are tracked like a cleanup: the timeout and an interrupted caller only stop
     * waiting, and the next activation of the plugin waits for them. Only a shutdown interrupts
     * them, which cancels the run (see {@link PluginMigrator}). Returns whether the plugin may be
     * enabled.
     */
    const migrateEntry = (entry: Entry, op: Operation): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        const folder = entry.definition.migrations;
        if (folder === undefined) return true;
        setState(entry, "migrating");
        if (Option.isNone(migrator)) {
          fail(entry, "migration", "declares migrations, but the host has no migrator");
          return false;
        }
        const pluginId = entry.definition.id;
        // Once nobody waits for the outcome any more, the fiber itself reports it.
        const watch = { abandoned: false };
        const timeout = op.migrationTimeout ?? migrationTimeout;
        const migration = migrator.value.migrate({ pluginId, folder, timeout }).pipe(
          Effect.onExit(exit =>
            Effect.sync(() => {
              if (!watch.abandoned) return;
              if (Exit.isSuccess(exit)) entry.log.info("plugin migrations finished in the background");
              else if (Cause.hasInterruptsOnly(exit.cause)) entry.log.info("plugin migrations cancelled");
              else {
                entry.log.error("plugin migrations failed in the background", {
                  errorType: errorType(Cause.squash(exit.cause)),
                });
              }
            })
          )
        );
        // Interruptible, but only a shutdown interrupts it: the timeout and the caller stop waiting.
        const running = yield* startCleanup(entry, migration, { migration: true });
        op.migrated = true;
        // The shutdown may have started after the last check but before this cleanup was recorded.
        if (halting()) running.fiber.interruptUnsafe();
        const outcome = yield* op.restore(untilHalt(Fiber.await(running.fiber), timeout)).pipe(Effect.exit);
        if (Exit.isFailure(outcome)) {
          watch.abandoned = true;
          op.interrupted = true;
          fail(entry, "interrupted", "the caller was interrupted while the migrations were running");
          return false;
        }
        if (outcome.value === HALTED) {
          // The shutdown cancels the run; `disableAll` waits for it to end, within its budget.
          watch.abandoned = true;
          op.interrupted = true;
          fail(entry, "interrupted", "the host stopped while the migrations were running");
          return false;
        }
        if (Option.isNone(outcome.value)) {
          watch.abandoned = true;
          fail(entry, "pending", `migrations did not finish within ${Duration.format(timeout)}`);
          return false;
        }
        return settleMigration(entry, outcome.value.value);
      });

    /** Records the outcome of a plugin's migrations. Returns whether the plugin may be enabled. */
    const settleMigration = (entry: Entry, exit: Exit.Exit<unknown, unknown>): boolean => {
      if (Exit.isSuccess(exit)) {
        entry.log.info("plugin migrated");
        return true;
      }
      if (Cause.hasInterruptsOnly(exit.cause)) {
        fail(entry, "interrupted", "the host stopped while the migrations were running");
        return false;
      }
      const error = Cause.squash(exit.cause);
      if (error instanceof MigrationLocked) {
        fail(entry, "locked", `${error.message} after ${Duration.format(error.waited)}; it is retried later`);
      } else {
        const type = errorType(error);
        // The migrator's own error says what the database answered by its SQLSTATE only; another
        // error is a defect, shown by its type.
        const code = error instanceof MigrationFailed ? sqlStateOf(error) : undefined;
        const detail = error instanceof MigrationFailed ? (code === undefined ? "" : ` (${code})`) : ` (${type})`;
        fail(entry, "migration", `migrations failed${detail}`, type);
      }
      return false;
    };

    /**
     * After a `replace` whose new version outlived `migrationTimeout`: its migrations cannot be
     * interrupted and will end, so wait for them (at most another `migrationTimeout`) and go on
     * with the new version if they applied. Past that cap, returns true: the new version stays in
     * place, failed as `pending`, since its migrations may still apply.
     */
    const settlePendingMigration = (entry: Entry, op: Operation): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        if (entry.state !== "failed" || entry.failure?.reason !== "pending") return false;
        const pending = [...cleanups].find(cleanup => cleanup.pluginId === entry.definition.id && cleanup.migration);
        if (!pending) return false;
        entry.log.info("waiting for the new version's migrations to finish");
        const done = yield* untilHalt(Fiber.await(pending.fiber), migrationTimeout);
        if (done === HALTED) {
          op.interrupted = true;
          fail(entry, "interrupted", "the host stopped while the migrations of the new version were running");
          return false;
        }
        if (Option.isNone(done)) {
          const waited = Duration.format(Duration.sum(migrationTimeout, migrationTimeout));
          fail(entry, "pending", `migrations of the new version did not finish within ${waited}`);
          return true;
        }
        if (settleMigration(entry, done.value)) {
          setState(entry, "registered");
          yield* enableEntry(entry, op, { migrate: false });
        }
        return false;
      });

    /** `migrate: false` skips the migrations, for a version whose migrations already ran. */
    const enableEntry = (entry: Entry, op: Operation, { migrate = true } = {}): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (op.interrupted || entry.state === "enabled") return;
        // An interruption that arrived outside the waits stops here, before anything starts, and
        // so does a shutdown.
        if (halting() || Exit.isFailure(yield* Effect.exit(op.restore(Effect.void)))) {
          op.interrupted = true;
          return;
        }
        entry.wanted = true;
        if (missingServices(entry).length > 0) {
          const cycle = cycleThrough(entry);
          if (cycle) return fail(entry, "cycle", `dependency cycle: ${cycle.join(" -> ")}`);
          if (entry.state !== "waiting") {
            entry.log.info("plugin waiting for services", { waitingFor: missingServices(entry) });
          }
          const { suspendedBy } = entry;
          return setState(entry, "waiting", suspendedBy === undefined ? {} : { suspendedBy });
        }

        yield* awaitCleanups(cleanup => cleanup.pluginId === entry.definition.id, entry.log, { untilHalt: true });
        // The only wait before the migrations start: a shutdown may have begun during it.
        if (halting()) {
          op.interrupted = true;
          return;
        }
        if (migrate && !(yield* migrateEntry(entry, op))) return;
        setState(entry, "enabling");
        const scope = yield* Scope.make();
        // `definePlugin` checked at compile time that `enable` only needs Scope, Plugin and the
        // services listed in `requires`; `contextFor` provides exactly those keys at runtime.
        const enable = entry.definition.enable as Effect.Effect<unknown, unknown, Scope.Scope | Plugin>;
        // A fiber of its own, whose context replaces the caller's: the timeout and an interrupted
        // caller stop waiting on it without waiting for it to stop.
        const running = yield* Effect.forkDetach(
          enable.pipe(
            Scope.provide(scope),
            Effect.updateContext((_caller: Context.Context<never>) => contextFor(entry))
          ),
          { uninterruptible: false }
        );
        const outcome = yield* op.restore(untilHalt(Fiber.await(running), enableTimeout)).pipe(Effect.exit);

        if (Exit.isFailure(outcome) || outcome.value === HALTED || Option.isNone(outcome.value)) {
          // Stop the plugin, then release what it acquired, in the background.
          yield* startCleanup(entry, Effect.andThen(Fiber.interrupt(running), Scope.close(scope, Exit.void)));
          if (Exit.isFailure(outcome)) {
            op.interrupted = true;
            return fail(entry, "interrupted", "the caller was interrupted while enable was running");
          }
          if (outcome.value === HALTED) {
            op.interrupted = true;
            return fail(entry, "interrupted", "the host stopped while enable was running");
          }
          return fail(entry, "timeout", `enable did not finish within ${Duration.format(enableTimeout)}`);
        }
        const exit = outcome.value.value;
        if (Exit.isFailure(exit)) {
          yield* release(entry, scope, exit);
          const type = errorType(Cause.squash(exit.cause));
          return fail(entry, "error", `enable failed (${type})`, type);
        }
        const value = exit.value;
        if (value !== undefined && !Context.isContext(value)) {
          yield* release(entry, scope, Exit.void);
          return fail(entry, "contract", "enable returned something that is not a Context");
        }
        const provided: Context.Context<never> = value ?? Context.empty();
        const notProvided = entry.definition.provides.filter(({ key }) => !holds(provided, key));
        if (notProvided.length > 0) {
          yield* release(entry, scope, Exit.void);
          const keys = notProvided.map(({ key }) => `"${key}"`).join(", ");
          return fail(entry, "contract", `enable did not return ${keys}, listed in provides`);
        }

        entry.scope = scope;
        entry.provided = provided;
        setState(entry, "enabled");
        entry.log.info("plugin enabled");
      });

    /** Starts the waiting plugins whose services are all available, until none is left. */
    const startWaiting = (op: Operation): Effect.Effect<void> =>
      Effect.gen(function* () {
        const tried = new Set<Entry>();
        for (;;) {
          if (op.interrupted) return;
          const ready = [...entries.values()].find(
            entry =>
              !tried.has(entry) && entry.state === "waiting" && entry.wanted && missingServices(entry).length === 0
          );
          if (!ready) return;
          tried.add(ready);
          yield* enableEntry(ready, op);
        }
      });

    /**
     * Stops a plugin: the plugins that require its services first, then its own scope.
     * `cause` tells why: an explicit disable keeps it off, a provider going away makes it wait,
     * a shutdown just stops it.
     */
    const disableEntry = (
      entry: Entry,
      cause: { readonly explicit: true } | { readonly suspendedBy: string } | { readonly shutdown: true }
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        if ("explicit" in cause) entry.wanted = false;
        if (entry.state !== "enabled") {
          // A waiting plugin is not left armed across an explicit disable or a shutdown.
          if ("explicit" in cause || ("shutdown" in cause && entry.state === "waiting")) setState(entry, "disabled");
          return;
        }
        for (const other of dependentsOf(entry)) {
          if (other.state === "enabled") yield* disableEntry(other, { suspendedBy: entry.definition.id });
        }
        // A dependent still releasing in the background may be using this provider, even one
        // that was unregistered since.
        yield* awaitCleanups(cleanup => cleanup.requires.some(key => provides(entry, key)), entry.log);
        const scope = entry.scope;
        delete entry.scope;
        delete entry.provided;
        if ("suspendedBy" in cause) setState(entry, "waiting", { suspendedBy: cause.suspendedBy });
        else setState(entry, "disabled");
        if (scope) yield* release(entry, scope, Exit.void);
        entry.log.info("plugin disabled", "suspendedBy" in cause ? { suspendedBy: cause.suspendedBy } : undefined);
      });

    /**
     * Stops every plugin, each once the plugins that require its services have stopped, the others
     * in parallel, then waits for the cleanups still running. Every wait ends by the shutdown
     * deadline.
     */
    const disableEverything = Effect.suspend(() => {
      // Dependents first: a plugin only waits for the ones before it, so the waits never loop.
      const steps = ordered()
        .toReversed()
        .map(entry => ({ entry, stopped: Deferred.makeUnsafe<void>() }));
      const stop = ({ entry, stopped }: (typeof steps)[number], index: number) => {
        const dependents = steps
          .slice(0, index)
          .filter(step => requiredKeys(step.entry).some(key => provides(entry, key)));
        return Effect.forEach(dependents, step => Deferred.await(step.stopped), { discard: true }).pipe(
          Effect.andThen(disableEntry(entry, { shutdown: true })),
          Effect.ensuring(Deferred.done(stopped, Exit.void))
        );
      };
      return Effect.andThen(
        Effect.forEach(steps, stop, { concurrency: "unbounded", discard: true }),
        awaitCleanups(() => true, logger("ntplatform"))
      );
    });

    /**
     * Starts a shutdown, or makes the one under way `final`. The migrations that run are
     * cancelled, and the waits of the running operation end (see `halt`).
     */
    const startShutdown = (final: boolean) =>
      Effect.sync(() => {
        if (closed) return;
        stopping = true;
        if (shutdown !== undefined) {
          if (final) shutdown.final = true;
          return;
        }
        shutdown = { deadline: elapsedMillis() + shutdownTimeout, final };
        Deferred.doneUnsafe(halted, Exit.void);
        for (const cleanup of cleanups) if (cleanup.migration) cleanup.fiber.interruptUnsafe();
      });

    /** Ends the shutdown once the last `disableAll` returns, unless `halt` made it last until `close`. */
    const endShutdown = Effect.sync(() => {
      stops--;
      if (stops > 0 || shutdown === undefined || (shutdown.final && !closed)) return;
      shutdown = undefined;
      halted = Deferred.makeUnsafe<void>();
    });

    /** Runs a `disableAll` or `close` within the shutdown it starts. */
    const asShutdown = <A>(effect: Effect.Effect<A>): Effect.Effect<A> =>
      Effect.uninterruptible(
        Effect.andThen(
          Effect.andThen(
            startShutdown(false),
            Effect.sync(() => {
              stops++;
            })
          ),
          effect.pipe(Effect.ensuring(endShutdown))
        )
      );

    /** Checks a definition that may have been written by hand (a discovered package, for instance). */
    const validate = (
      definition: PluginDefinition,
      replacing?: Entry
    ): Effect.Effect<void, InvalidPlugin | ServiceConflict> =>
      Effect.gen(function* () {
        // A discovered module may hand anything over, whatever the type says.
        const candidate: unknown = definition;
        if (typeof candidate !== "object" || candidate === null) {
          return yield* new InvalidPlugin({ id: String(candidate), reason: "a plugin definition must be an object" });
        }
        const id = String(definition.id);
        // Each attempt states its claims anew, even one refused before its subjects are read: an
        // earlier refusal of this plugin no longer counts (see `contestedSubjects`).
        claims.delete(id);
        const invalid = (reason: string) => new InvalidPlugin({ id, reason });
        if (typeof definition.id !== "string" || !isPluginId(definition.id)) {
          return yield* invalid("the id must be a kebab-case string");
        }
        if (typeof definition.name !== "string") return yield* invalid("the name must be a string");
        for (const field of ["requires", "provides"] as const) {
          const keys: unknown = definition[field];
          if (!Array.isArray(keys) || !keys.every(key => Context.isKey(key))) {
            return yield* invalid(`${field} must be a list of service keys`);
          }
        }
        if (!Effect.isEffect(definition.enable)) return yield* invalid("enable must be an Effect");
        const authorization = pluginAuthorizationProblem(id, definition.subjects, definition.roles);
        if (authorization !== undefined) return yield* invalid(authorization);
        // A subject has one owner: otherwise one plugin's roles would grant the other's data. The
        // host's records decide first, so that the order plugins register in never does. Every
        // subject is checked, so that each owner it contests is known, and the error lists them all.
        const conflicts: { readonly subject: string; readonly owner: string }[] = [];
        const contested = new Set<string>();
        for (const subject of definition.subjects ?? []) {
          const recorded = options.subjectOwner?.(subject);
          if (recorded !== undefined && recorded !== id) {
            conflicts.push({ subject, owner: recorded });
            continue;
          }
          const owner = [...entries.values()].find(
            entry => entry !== replacing && entry.definition.id !== id && entry.definition.subjects?.includes(subject)
          );
          if (owner) {
            // With a record naming this plugin, the backend grants nothing to the other one's roles
            // on the subject already: there is nothing to contest.
            if (recorded === undefined) contested.add(subject);
            conflicts.push({ subject, owner: owner.definition.id });
          }
        }
        // A refused replacement claims nothing: its plugin keeps running its own subjects (and a
        // replacement under another id is refused anyway).
        if (contested.size > 0 && replacing === undefined) claims.set(id, contested);
        if (conflicts.length > 0) {
          for (const conflict of conflicts) {
            logger(id).warn("plugin refused: its subject belongs to another plugin", conflict);
          }
          return yield* invalid(
            conflicts.map(({ subject, owner }) => `the subject "${subject}" belongs to "${owner}"`).join("; ")
          );
        }
        const { migrations } = definition;
        if (migrations !== undefined && (typeof migrations !== "string" || !isAbsolute(migrations))) {
          return yield* invalid("migrations must be an absolute path");
        }
        if (migrations !== undefined) {
          // Its schema is named after its id: refuse now an id that does not fit, not at enable.
          const tooLong = yield* Effect.exit(Effect.try(() => pluginSchemaName(id)));
          if (Exit.isFailure(tooLong)) return yield* invalid("the id is too long for the plugin's database schema");
        }
        for (const service of definition.provides) {
          const { key } = service;
          if (IMPLICIT_SERVICES.has(key)) return yield* invalid(`"${key}" is reserved to the host`);
          if (holds(hostServices, key)) {
            return yield* new ServiceConflict({ service: key, providedBy: "the host", plugin: id });
          }
          const other = providerOf(key, replacing);
          if (other) return yield* new ServiceConflict({ service: key, providedBy: other.definition.id, plugin: id });
        }
        if (replacing) {
          for (const { key } of replacing.definition.provides) {
            if (definition.provides.some(service => service.key === key)) continue;
            const dependent = dependentsOf(replacing).find(
              other => other !== replacing && requiredKeys(other).includes(key)
            );
            if (dependent) {
              return yield* invalid(
                `the new version no longer provides "${key}", which "${dependent.definition.id}" requires`
              );
            }
          }
        }
      });

    return {
      list: Effect.sync(() => [...entries.values()].map(toStatus)),
      contestedSubjects: Effect.sync(() => {
        const subjects = [...claims]
          .filter(([claimant]) => !entries.has(claimant))
          .flatMap(([, claimed]) => Array.from(claimed))
          .filter(subject => ownedByRegistered(subject) && options.subjectOwner?.(subject) === undefined);
        return new Set(subjects);
      }),
      withdrawClaims: id =>
        Effect.sync(() => {
          if (claims.delete(id)) options.onRegistryChange?.();
        }),
      declarations: Effect.sync(
        () =>
          new Map(
            [...entries.values()].flatMap(({ definition: { id, subjects = [], roles = [] } }) =>
              subjects.length || roles.length ? [[id, { subjects, roles }] as const] : []
            )
          )
      ),
      status: id => find(id).pipe(Effect.map(toStatus)),
      register: definition =>
        serialized(() =>
          Effect.gen(function* () {
            yield* validate(definition);
            if (entries.has(definition.id)) return yield* new DuplicatePlugin({ id: definition.id });
            const entry: Entry = { definition, log: logger(definition.id), state: "registered", wanted: true };
            entries.set(definition.id, entry);
            return toStatus(entry);
          })
        ).pipe(Effect.ensuring(registryChanged)),
      replace: (id, definition) =>
        serialized(() =>
          Effect.gen(function* () {
            const op = uninterrupted();
            const entry = yield* find(id);
            yield* validate(definition, entry);
            if (definition.id !== id) {
              return yield* new InvalidPlugin({
                id: definition.id,
                reason: `a replacement of "${id}" must keep its id`,
              });
            }
            const previous = entry.definition;
            const wasRunning = entry.state === "enabled";
            const wasWaiting = entry.state === "waiting";
            const { wanted, suspendedBy } = entry;
            yield* disableEntry(entry, { suspendedBy: id });
            entry.definition = definition;
            // A plugin does not wait for itself: its own suspension ends with the swap.
            setState(entry, wanted ? "registered" : "disabled");
            entry.wanted = wanted;
            if (!wasRunning) {
              // A waiting plugin keeps waiting, now for the services the new version requires.
              if (wasWaiting && wanted) {
                setState(entry, "waiting", suspendedBy === undefined ? {} : { suspendedBy });
                yield* enableEntry(entry, op);
                yield* startWaiting(op);
              }
              return toStatus(entry);
            }
            yield* enableEntry(entry, op);
            if (yield* settlePendingMigration(entry, op)) {
              // The old code must not run while the new schema may still be changing.
              yield* startWaiting(op);
              const reason = entry.failure?.message ?? "its migrations are still running";
              return yield* new ReplaceFailed({
                id,
                reason,
                restored: false,
                current: "new",
                ...failureOf(entry.failure),
              });
            }
            if (entry.state !== "enabled") {
              const reason =
                entry.state === "waiting"
                  ? `it waits for ${missingServices(entry)
                      .map(key => `"${key}"`)
                      .join(", ")}`
                  : (entry.failure?.message ?? "it failed");
              const failure = entry.state === "failed" ? failureOf(entry.failure) : {};
              /**
               * The host stops: nothing restarts. The new version stays once its migrations
               * started, since they may have committed before their cancellation took effect
               * (the next start runs them again, a no-op if so); otherwise the previous one is
               * put back.
               */
              const stoppedDuringUpgrade = () => {
                const current = op.migrated ? "new" : "previous";
                if (current === "previous") entry.definition = previous;
                if (entry.state !== "failed") fail(entry, "interrupted", "the host stopped during the upgrade");
                const stoppedBy = failureOf(entry.failure);
                return new ReplaceFailed({ id, reason, restored: false, current, ...stoppedBy });
              };
              if (halting()) return yield* stoppedDuringUpgrade();
              // The previous version only comes back once the new one has fully stopped.
              yield* awaitCleanups(cleanup => cleanup.pluginId === id, entry.log, { untilHalt: true });
              if (halting()) return yield* stoppedDuringUpgrade();
              entry.definition = previous;
              if ([...cleanups].some(cleanup => cleanup.pluginId === id)) {
                fail(entry, "error", "the new version is still stopping; enable the plugin again once it has");
                return yield* new ReplaceFailed({ id, reason, restored: false, current: "previous", ...failure });
              }
              setState(entry, "registered");
              // The previous version's migrations ran when it was enabled.
              yield* enableEntry(entry, op, { migrate: false });
              yield* startWaiting(op);
              return yield* new ReplaceFailed({
                id,
                reason,
                restored: toStatus(entry).state === "enabled",
                current: "previous",
                ...failure,
              });
            }
            yield* startWaiting(op);
            return toStatus(entry);
          })
        ).pipe(Effect.ensuring(registryChanged)),
      unregister: id =>
        serialized(() =>
          Effect.gen(function* () {
            const entry = yield* find(id);
            yield* disableEntry(entry, { explicit: true });
            entries.delete(id);
            claims.delete(id);
          })
        ).pipe(Effect.ensuring(registryChanged)),
      enable: (id, { unlessDisabled = false } = {}) =>
        serialized(op =>
          Effect.gen(function* () {
            const entry = yield* find(id);
            if (unlessDisabled && (!entry.wanted || stopping || halting())) return toStatus(entry);
            // Starting a plugin by hand means the host runs again, unless it is stopping right now:
            // `retryFailed` would otherwise go on trying the failed plugins.
            if (!halting()) stopping = false;
            yield* enableEntry(entry, op);
            yield* startWaiting(op);
            return toStatus(entry);
          })
        ),
      disable: id =>
        serialized(() =>
          find(id).pipe(
            Effect.tap(entry => disableEntry(entry, { explicit: true })),
            Effect.map(toStatus)
          )
        ),
      enableAll: serialized(op =>
        Effect.gen(function* () {
          if (!halting()) stopping = false;
          const candidates = ordered().filter(
            entry =>
              entry.wanted && (entry.state !== "failed" || (entry.failure && RETRYABLE.has(entry.failure.reason)))
          );
          yield* Effect.forEach(candidates, entry => enableEntry(entry, op), { discard: true });
          yield* startWaiting(op);
        })
      ),
      retryFailed: (retry = {}) =>
        Effect.suspend(() => {
          const olderThan = Duration.toMillis(Duration.fromInputUnsafe(retry.olderThan ?? 0));
          const maxDelay =
            retry.backoff === undefined ? olderThan : Duration.toMillis(Duration.fromInputUnsafe(retry.backoff.max));
          const ids = retry.ids === undefined ? undefined : new Set(retry.ids);
          const delayOf = (entry: Entry) =>
            retry.backoff === undefined || olderThan === 0
              ? olderThan
              : // Past 30 doublings the cap has long been reached; 2 ** 1024 would be Infinity.
                Math.min(olderThan * 2 ** Math.min(entry.retries ?? 0, 30), maxDelay);
          const dueButMigrating = (entry: Entry) =>
            entry.wanted &&
            entry.state === "failed" &&
            entry.failure !== undefined &&
            RETRYABLE.has(entry.failure.reason) &&
            (ids === undefined || ids.has(entry.definition.id)) &&
            elapsedMillis() - (entry.failedAt ?? 0) >= delayOf(entry);
          // A retry while this host still migrates it would only start the same run again.
          const due = (entry: Entry) => dueButMigrating(entry) && !migratingHere(entry);
          for (const entry of entries.values()) {
            if (entry.skipReported || !dueButMigrating(entry) || !migratingHere(entry)) continue;
            // Said once: a run that never ends keeps the plugin out of the retries until a restart.
            entry.skipReported = true;
            entry.log.warn("plugin not retried while its migrations still run on this host");
          }
          // Checked again under the lock: the operation that runs may change the plugins.
          if (closed || stopping || ![...entries.values()].some(due)) return Effect.succeed([]);
          return serialized(
            op =>
              Effect.gen(function* () {
                if (stopping) return [];
                op.migrationTimeout =
                  retry.migrationTimeout === undefined
                    ? Duration.min(Duration.seconds(10), migrationTimeout)
                    : Duration.fromInputUnsafe(retry.migrationTimeout);
                const candidates = ordered().filter(due);
                for (const entry of candidates) {
                  entry.log.info("plugin retried", { reason: entry.failure?.reason });
                  const retries = (entry.retries ?? 0) + 1;
                  yield* enableEntry(entry, op);
                  if (entry.state === "failed") entry.retries = retries;
                }
                yield* startWaiting(op);
                return candidates.map(entry => entry.definition.id);
              }),
            Effect.succeed([])
          );
        }),
      halt: startShutdown(true),
      disableAll: asShutdown(
        serialized(() =>
          Effect.andThen(
            Effect.sync(() => {
              stopping = true;
            }),
            disableEverything
          )
        )
      ),
      close: asShutdown(
        lock.withPermits(1)(
          Effect.suspend(() =>
            closed
              ? Effect.void
              : Effect.andThen(
                  disableEverything,
                  Effect.sync(() => {
                    closed = true;
                  })
                )
          )
        )
      ),
    };
  });

/** A SQLSTATE is five letters or digits: anything else a migrator put there is not shown. */
function sqlStateOf({ sqlState }: MigrationFailed): string | undefined {
  return typeof sqlState === "string" && /^[0-9A-Z]{5}$/u.test(sqlState) ? sqlState : undefined;
}

/** The fields of a `ReplaceFailed` that describe the new version's failure. */
function failureOf(failure: PluginFailure | undefined): { failure?: FailureReason; errorType?: string } {
  if (failure === undefined) return {};
  return { failure: failure.reason, ...(failure.errorType === undefined ? {} : { errorType: failure.errorType }) };
}

/** Membership, not `Context.getOption`, which also finds `Context.Reference` defaults. */
function holds(context: Context.Context<never>, key: string): boolean {
  return context.mapUnsafe.has(key);
}

function consoleLogger(pluginId: string): Logger {
  const write = (level: "info" | "warn" | "error") => (message: string, data?: Readonly<Record<string, unknown>>) => {
    const own = { time: new Date().toISOString(), level, plugin: pluginId, message };
    // The host's fields first in the line, and last to be set: a plugin cannot log as another.
    console[level](JSON.stringify(Object.assign({ ...own }, withoutErrors(data), own)));
  };
  return { info: write("info"), warn: write("warn"), error: write("error") };
}

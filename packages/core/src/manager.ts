/**
 * Plugin registry and lifecycle.
 *
 * Plugins can be registered, replaced and unregistered while the host runs. Enabling runs the
 * plugin's `enable` Effect in a scope of its own, with the host services and the provider services
 * it requires, and nothing else; disabling closes that scope, which releases everything the plugin
 * acquired in reverse order. A plugin whose required services are not available waits for them,
 * and starts as soon as they are.
 *
 * Lifecycle operations run one at a time and are never cancelled halfway. An interrupted caller
 * only stops waiting on the `enable` that is running, which the manager then cleans up on its own;
 * the plugins after it are left untouched. Releases always complete, bounded by `disableTimeout`.
 * Starting the plugins that wait for a provider happens inside the operation that enabled it, so
 * one operation may run several `enable`s in a row.
 *
 * Never call the manager from a plugin's `enable` or finalizers: the operation would wait on the
 * one that is running it.
 *
 * @module
 */
import { Plugin, isPluginId, type Logger, type PluginDefinition } from "@neotamia/ntplatform-sdk";
import { Cause, Context, Data, Duration, Effect, Exit, Fiber, Layer, Option, Scope, Semaphore } from "effect";

export type PluginState = "registered" | "enabling" | "enabled" | "waiting" | "disabled" | "failed";

/** Why a plugin is `failed`. */
export type FailureReason =
  /** `enable` failed or died. */
  | "error"
  /** `enable` did not finish within `enableTimeout`. */
  | "timeout"
  /** The caller was interrupted while `enable` was running. `enableAll` retries it. */
  | "interrupted"
  /** `enable` did not return a `Context` with every service the plugin lists in `provides`. */
  | "contract"
  /** The plugin requires, directly or not, a service that only it can bring. */
  | "cycle";

export interface PluginFailure {
  readonly reason: FailureReason;
  readonly message: string;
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

/** The new version of a running plugin failed to enable; the previous version runs again. */
export class ReplaceFailed extends Data.TaggedError("ReplaceFailed")<{
  readonly id: string;
  readonly failure: PluginFailure;
}> {
  override get message(): string {
    return `The new version of "${this.id}" failed to enable (${this.failure.message}); the previous version runs again`;
  }
}

export interface PluginManagerOptions<HostServices = never> {
  /**
   * Services the host gives every plugin that lists them in `requires` (HTTP mount point, database,
   * ...). No plugin can provide a service the host already provides.
   */
  readonly services?: Context.Context<HostServices>;
  /** Logger of each plugin. Defaults to JSON lines on the console. */
  readonly logger?: (pluginId: string) => Logger;
  /** How long `enable` may run before the plugin fails. Defaults to 10 seconds. */
  readonly enableTimeout?: Duration.Input;
  /**
   * How long releasing a plugin may take before the manager moves on and lets the release finish
   * in the background. Defaults to 10 seconds.
   */
  readonly disableTimeout?: Duration.Input;
}

export interface PluginManagerShape {
  readonly list: Effect.Effect<readonly PluginStatus[]>;
  readonly status: (id: string) => Effect.Effect<PluginStatus, UnknownPlugin>;
  /** Adds a plugin in the `registered` state. */
  readonly register: (
    definition: PluginDefinition
  ) => Effect.Effect<PluginStatus, DuplicatePlugin | InvalidPlugin | ServiceConflict>;
  /**
   * Swaps the definition of a registered plugin (an upgrade), keeping whether it was disabled
   * explicitly. The new definition is validated before anything stops. A running plugin is
   * restarted with it; if the new version fails to enable, the previous one is restored and
   * restarted, and the operation fails with `ReplaceFailed`.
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
  readonly enable: (id: string) => Effect.Effect<PluginStatus, UnknownPlugin>;
  /** Disables a plugin until it is enabled again. Its dependents wait for a provider. */
  readonly disable: (id: string) => Effect.Effect<PluginStatus, UnknownPlugin>;
  /**
   * Enables every plugin that was not disabled explicitly, providers before the plugins that
   * require them. Plugins that failed are skipped, except the ones whose enable was interrupted.
   */
  readonly enableAll: Effect.Effect<void>;
  /** Stops every plugin, dependents first, without recording it as an explicit disable. */
  readonly disableAll: Effect.Effect<void>;
  /** `disableAll`, waits for background releases, then refuses any further operation. */
  readonly close: Effect.Effect<void>;
}

export class PluginManager extends Context.Service<PluginManager, PluginManagerShape>()("ntplatform/PluginManager") {
  /** The manager is closed (every plugin stopped) when the layer is released. */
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
  suspendedBy?: string;
  scope?: Scope.Closeable;
  provided?: Context.Context<never>;
  /** A release that outlived its timeout, or the cleanup of an abandoned `enable`. */
  cleanup?: Fiber.Fiber<unknown, unknown>;
}

/** State shared by the steps of one lifecycle operation. */
interface Operation {
  /** Restores the caller's interruptibility, around the waits on a plugin's `enable` only. */
  readonly restore: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  /** Set once the caller was interrupted: the remaining plugins are left as they are. */
  interrupted: boolean;
}

/** Keys a plugin may list in `requires` but that are never looked up as services. */
const IMPLICIT_SERVICES: ReadonlySet<string> = new Set([Plugin.key, Scope.Scope.key]);

export const makePluginManager = <HostServices = never>(
  options: PluginManagerOptions<HostServices> = {}
): Effect.Effect<PluginManagerShape> =>
  Effect.gen(function* () {
    // `Context` is contravariant: once stored, the host services are only looked up by key.
    const hostServices: Context.Context<never> = options.services ?? Context.empty();
    const entries = new Map<string, Entry>();
    const lock = yield* Semaphore.make(1);
    const enableTimeout = Duration.fromInputUnsafe(options.enableTimeout ?? "10 seconds");
    const disableTimeout = Duration.fromInputUnsafe(options.disableTimeout ?? "10 seconds");
    const logger = options.logger ?? consoleLogger;
    let closed = false;

    /** One operation at a time, never cancelled halfway (see the module documentation). */
    const serialized = <A, E>(operation: (op: Operation) => Effect.Effect<A, E>): Effect.Effect<A, E> =>
      lock.withPermits(1)(
        Effect.uninterruptibleMask(restore =>
          closed ? Effect.die(new Error("The plugin manager is closed")) : operation({ restore, interrupted: false })
        )
      );

    const provides = (entry: Entry, key: string) => entry.definition.provides.some(service => service.key === key);
    const providerOf = (key: string, except?: Entry) =>
      [...entries.values()].find(entry => entry !== except && provides(entry, key));
    const enabledProvider = (key: string) =>
      [...entries.values()].find(entry => entry.state === "enabled" && provides(entry, key));
    const requiredServices = (entry: Entry) =>
      entry.definition.requires.filter(({ key }) => !IMPLICIT_SERVICES.has(key));
    const missingServices = (entry: Entry) =>
      requiredServices(entry)
        .map(({ key }) => key)
        .filter(key => !holds(hostServices, key) && enabledProvider(key) === undefined);
    const dependentsOf = (provider: Entry) =>
      [...entries.values()].filter(entry => requiredServices(entry).some(({ key }) => provides(provider, key)));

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
      delete entry.failure;
      delete entry.suspendedBy;
      Object.assign(entry, details);
    };

    const fail = (entry: Entry, reason: FailureReason, message: string) => {
      setState(entry, "failed", { failure: { reason, message } });
      entry.log.error("plugin failed", { reason, error: message });
    };

    /**
     * Only the services the plugin requires, then its own `Plugin` service last, so a provider can
     * neither leak other services nor replace the plugin's identity.
     */
    const contextFor = (entry: Entry): Context.Context<Plugin> => {
      let context: Context.Context<never> = Context.empty();
      for (const service of requiredServices(entry)) {
        const source = holds(hostServices, service.key) ? hostServices : enabledProvider(service.key)?.provided;
        if (source) context = Context.merge(context, Context.pick(service)(source));
      }
      return Context.add(context, Plugin, { id: entry.definition.id, log: entry.log });
    };

    /** Plugin ids of a dependency cycle through `entry`, if its required services lead back to it. */
    const cycleThrough = (entry: Entry): readonly string[] | undefined => {
      const explored = new Set<Entry>();
      const visit = (current: Entry, path: readonly string[]): readonly string[] | undefined => {
        for (const { key } of requiredServices(current)) {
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
        for (const { key } of requiredServices(entry)) {
          const provider = providerOf(key);
          if (provider) visit(provider);
        }
        order.push(entry);
      };
      for (const entry of entries.values()) visit(entry);
      return order;
    };

    /** Waits, at most `disableTimeout`, for the background cleanup of an earlier activation. */
    const awaitCleanup = (entry: Entry): Effect.Effect<void> =>
      Effect.gen(function* () {
        const cleanup = entry.cleanup;
        if (!cleanup) return;
        const done = yield* Effect.timeoutOption(Fiber.await(cleanup), disableTimeout);
        if (Option.isSome(done)) delete entry.cleanup;
        else entry.log.warn("an earlier release of the plugin is still running");
      });

    /**
     * Closes a plugin scope, waiting at most `disableTimeout`: a release that dies is logged, one
     * that hangs goes on in the background, and the manager moves on either way. Never
     * interruptible, so a shutdown driven by an interrupted fiber still waits for the releases.
     */
    const release = (entry: Entry, scope: Scope.Closeable, exit: Exit.Exit<unknown, unknown>) =>
      Effect.gen(function* () {
        const closing = yield* Effect.forkDetach(Scope.close(scope, exit));
        const outcome = yield* Effect.timeoutOption(Fiber.await(closing), disableTimeout);
        if (Option.isNone(outcome)) {
          entry.cleanup = closing;
          entry.log.error("plugin release still running in the background", {
            timeout: Duration.format(disableTimeout),
          });
        } else if (Exit.isFailure(outcome.value)) {
          entry.log.error("plugin release failed", { error: describe(Cause.squash(outcome.value.cause)) });
        }
      });

    const enableEntry = (entry: Entry, op: Operation): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (op.interrupted || entry.state === "enabled") return;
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

        yield* awaitCleanup(entry);
        setState(entry, "enabling");
        const scope = yield* Scope.make();
        // `definePlugin` checked at compile time that `enable` only needs Scope, Plugin and the
        // services listed in `requires`; `contextFor` provides exactly those keys at runtime.
        const enable = entry.definition.enable as Effect.Effect<unknown, unknown, Scope.Scope | Plugin>;
        // A fiber of its own, with only the plugin's context (not the caller's): the timeout and an
        // interrupted caller stop waiting on it without waiting for it to stop.
        const running = yield* Effect.forkDetach(
          enable.pipe(
            Scope.provide(scope),
            // Replaces the context: nothing of the caller reaches the plugin.
            Effect.updateContext((_caller: Context.Context<never>) => contextFor(entry))
          ),
          { uninterruptible: false }
        );
        const outcome = yield* op.restore(Effect.timeoutOption(Fiber.await(running), enableTimeout)).pipe(Effect.exit);

        if (Exit.isFailure(outcome) || Option.isNone(outcome.value)) {
          // Stop the plugin, then release what it acquired, in the background.
          entry.cleanup = yield* Effect.forkDetach(
            Effect.andThen(Fiber.interrupt(running), Scope.close(scope, Exit.void))
          );
          if (Exit.isFailure(outcome)) {
            op.interrupted = true;
            return fail(entry, "interrupted", "the caller was interrupted while enable was running");
          }
          return fail(entry, "timeout", `enable did not finish within ${Duration.format(enableTimeout)}`);
        }
        const exit = outcome.value.value;
        if (Exit.isFailure(exit)) {
          yield* release(entry, scope, exit);
          return fail(entry, "error", describe(Cause.squash(exit.cause)));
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
        const dependents = dependentsOf(entry);
        for (const other of dependents) {
          if (other.state === "enabled") yield* disableEntry(other, { suspendedBy: entry.definition.id });
        }
        // A dependent still releasing in the background may be using this provider.
        yield* Effect.forEach(dependents, awaitCleanup, { discard: true });
        const scope = entry.scope;
        delete entry.scope;
        delete entry.provided;
        if ("suspendedBy" in cause) setState(entry, "waiting", { suspendedBy: cause.suspendedBy });
        else setState(entry, "disabled");
        if (scope) yield* release(entry, scope, Exit.void);
        entry.log.info("plugin disabled", "suspendedBy" in cause ? { suspendedBy: cause.suspendedBy } : undefined);
      });

    const disableEverything = Effect.suspend(() =>
      Effect.gen(function* () {
        const reversed = ordered().toReversed();
        yield* Effect.forEach(reversed, entry => disableEntry(entry, { shutdown: true }), { discard: true });
        yield* Effect.forEach(reversed, awaitCleanup, { discard: true });
      })
    );

    /** Checks a definition that may have been written by hand (a discovered package, for instance). */
    const validate = (
      definition: PluginDefinition,
      replacing?: Entry
    ): Effect.Effect<void, InvalidPlugin | ServiceConflict> =>
      Effect.gen(function* () {
        const id = typeof definition.id === "string" ? definition.id : String(definition.id);
        const invalid = (reason: string) => new InvalidPlugin({ id, reason });
        if (!isPluginId(id)) return yield* invalid("the id must be kebab-case");
        if (typeof definition.name !== "string") return yield* invalid("the name must be a string");
        for (const field of ["requires", "provides"] as const) {
          const keys: unknown = definition[field];
          if (!Array.isArray(keys) || !keys.every(key => Context.isKey(key))) {
            return yield* invalid(`${field} must be a list of service keys`);
          }
        }
        if (!Effect.isEffect(definition.enable)) return yield* invalid("enable must be an Effect");
        for (const service of definition.provides) {
          const { key } = service;
          if (IMPLICIT_SERVICES.has(key)) return yield* invalid(`"${key}" is reserved to the host`);
          if (holds(hostServices, key)) {
            return yield* new ServiceConflict({ service: key, providedBy: "the host", plugin: id });
          }
          const other = providerOf(key, replacing);
          if (other) return yield* new ServiceConflict({ service: key, providedBy: other.definition.id, plugin: id });
        }
      });

    return {
      list: Effect.sync(() => [...entries.values()].map(toStatus)),
      status: id => find(id).pipe(Effect.map(toStatus)),
      register: definition =>
        serialized(() =>
          Effect.gen(function* () {
            if (entries.has(definition.id)) return yield* new DuplicatePlugin({ id: definition.id });
            yield* validate(definition);
            const entry: Entry = { definition, log: logger(definition.id), state: "registered", wanted: true };
            entries.set(definition.id, entry);
            return toStatus(entry);
          })
        ),
      replace: (id, definition) =>
        serialized(op =>
          Effect.gen(function* () {
            const entry = yield* find(id);
            if (definition.id !== id) {
              return yield* new InvalidPlugin({
                id: definition.id,
                reason: `a replacement of "${id}" must keep its id`,
              });
            }
            yield* validate(definition, entry);
            const previous = entry.definition;
            const wasRunning = entry.state === "enabled";
            const wasWaiting = entry.state === "waiting";
            const { wanted } = entry;
            yield* disableEntry(entry, { suspendedBy: id });
            entry.definition = definition;
            // A plugin does not wait for itself: its own suspension ends with the swap.
            setState(entry, wanted ? "registered" : "disabled");
            entry.wanted = wanted;
            if (!wasRunning) {
              // A waiting plugin keeps waiting, now for the services the new version requires.
              if (wasWaiting && wanted) yield* enableEntry(entry, op);
              return toStatus(entry);
            }
            yield* enableEntry(entry, op);
            if (entry.state === "failed" && !op.interrupted) {
              const failure = entry.failure ?? { reason: "error", message: "unknown failure" };
              entry.definition = previous;
              setState(entry, "registered");
              yield* enableEntry(entry, op);
              yield* startWaiting(op);
              return yield* new ReplaceFailed({ id, failure });
            }
            yield* startWaiting(op);
            return toStatus(entry);
          })
        ),
      unregister: id =>
        serialized(() =>
          Effect.gen(function* () {
            const entry = yield* find(id);
            yield* disableEntry(entry, { explicit: true });
            entries.delete(id);
          })
        ),
      enable: id =>
        serialized(op =>
          Effect.gen(function* () {
            const entry = yield* find(id);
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
          const candidates = ordered().filter(
            entry => entry.wanted && (entry.state !== "failed" || entry.failure?.reason === "interrupted")
          );
          yield* Effect.forEach(candidates, entry => enableEntry(entry, op), { discard: true });
          yield* startWaiting(op);
        })
      ),
      disableAll: serialized(() => disableEverything),
      close: serialized(() =>
        Effect.andThen(
          disableEverything,
          Effect.sync(() => {
            closed = true;
          })
        )
      ),
    };
  });

/** Membership, not `Context.getOption`, which also finds `Context.Reference` defaults. */
function holds(context: Context.Context<never>, key: string): boolean {
  return context.mapUnsafe.has(key);
}

/** Message of an error and of its causes. */
function describe(error: unknown): string {
  const messages: string[] = [];
  const seen = new Set<unknown>();
  for (let current: unknown = error; current !== undefined && current !== null && !seen.has(current);) {
    seen.add(current);
    const message = current instanceof Error ? current.message || current.name : stringify(current);
    if (message) messages.push(message);
    current = current instanceof Error ? current.cause : undefined;
  }
  return messages.length > 0 ? messages.join(": ") : "unknown error";
}

function stringify(value: unknown): string {
  if (typeof value !== "object") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

function consoleLogger(pluginId: string): Logger {
  const write = (level: "info" | "warn" | "error") => (message: string, data?: Readonly<Record<string, unknown>>) =>
    console[level](JSON.stringify({ time: new Date().toISOString(), level, plugin: pluginId, message, ...data }));
  return { info: write("info"), warn: write("warn"), error: write("error") };
}

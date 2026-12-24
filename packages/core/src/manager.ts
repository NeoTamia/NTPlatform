/**
 * Plugin registry and lifecycle.
 *
 * Plugins can be registered and unregistered while the host runs. Enabling runs the plugin's
 * `enable` Effect in a scope of its own, with the host services and the provider services it
 * requires; disabling closes that scope, which releases everything the plugin acquired in reverse
 * order. A plugin whose required services are not available waits for them, and starts as soon as
 * they are.
 *
 * Lifecycle operations run one at a time and are not cancelled halfway: an interrupted caller only
 * stops waiting on a plugin's `enable` or release, which the manager then cleans up on its own.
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
  /** The caller was interrupted while `enable` was running. */
  | "interrupted"
  /** `enable` did not return every service the plugin lists in `provides`. */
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
  /** Set when the plugin is `waiting`: the required services that are not available yet. */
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
  /** Disables a plugin (its dependents wait for a new provider), then forgets it. */
  readonly unregister: (id: string) => Effect.Effect<void, UnknownPlugin>;
  /**
   * Enables a plugin, or makes it wait for the services it requires. A failure is reported in the
   * returned status, not as an error. Enabling a provider also starts the plugins waiting for it,
   * one after the other.
   */
  readonly enable: (id: string) => Effect.Effect<PluginStatus, UnknownPlugin>;
  /** Disables a plugin until it is enabled again. Its dependents wait for a provider. */
  readonly disable: (id: string) => Effect.Effect<PluginStatus, UnknownPlugin>;
  /**
   * Enables every plugin that was not disabled explicitly, providers before the plugins that
   * require them.
   */
  readonly enableAll: Effect.Effect<void>;
  /** Stops every plugin, dependents first, without recording it as an explicit disable. */
  readonly disableAll: Effect.Effect<void>;
}

export class PluginManager extends Context.Service<PluginManager, PluginManagerShape>()("ntplatform/PluginManager") {
  /** The manager stops every plugin when the layer is released. */
  static layer<HostServices = never>(options: PluginManagerOptions<HostServices> = {}): Layer.Layer<PluginManager> {
    return Layer.effect(
      PluginManager,
      Effect.acquireRelease(makePluginManager(options), manager => manager.disableAll)
    );
  }
}

interface Entry {
  readonly definition: PluginDefinition;
  readonly log: Logger;
  state: PluginState;
  /** False once disabled explicitly: `enableAll` and provider returns leave the plugin off. */
  wanted: boolean;
  failure?: PluginFailure;
  waitingFor?: readonly string[];
  suspendedBy?: string;
  scope?: Scope.Closeable;
  provided?: Context.Context<never>;
}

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

    /** One operation at a time, never cancelled halfway (see the module documentation). */
    const serialized = <A, E>(operation: Effect.Effect<A, E>) => lock.withPermits(1)(Effect.uninterruptible(operation));

    const provides = (entry: Entry, key: string) => entry.definition.provides.some(service => service.key === key);
    const providerOf = (key: string) => [...entries.values()].find(entry => provides(entry, key));
    const enabledProvider = (key: string) =>
      [...entries.values()].find(entry => entry.state === "enabled" && provides(entry, key));
    const requiredServices = (entry: Entry) => entry.definition.requires.filter(({ key }) => key !== Plugin.key);
    const missingServices = (entry: Entry) =>
      requiredServices(entry)
        .map(({ key }) => key)
        .filter(key => !holds(hostServices, key) && enabledProvider(key) === undefined);

    const toStatus = ({ definition, state, failure, waitingFor, suspendedBy }: Entry): PluginStatus => ({
      id: definition.id,
      name: definition.name,
      state,
      ...(failure === undefined ? {} : { failure }),
      ...(waitingFor === undefined ? {} : { waitingFor }),
      ...(suspendedBy === undefined ? {} : { suspendedBy }),
    });

    // Looked up when the operation runs, so `register(p)` then `enable(p.id)` composes.
    const find = (id: string): Effect.Effect<Entry, UnknownPlugin> =>
      Effect.suspend(() => {
        const entry = entries.get(id);
        return entry ? Effect.succeed(entry) : Effect.fail(new UnknownPlugin({ id }));
      });

    const setState = (entry: Entry, state: PluginState, details: Omit<PluginStatus, "id" | "name" | "state"> = {}) => {
      entry.state = state;
      delete entry.failure;
      delete entry.waitingFor;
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

    /** Plugin ids of a dependency cycle through `entry`, if its missing services lead back to it. */
    const cycleThrough = (entry: Entry): readonly string[] | undefined => {
      const visit = (current: Entry, path: readonly string[]): readonly string[] | undefined => {
        for (const { key } of requiredServices(current)) {
          if (holds(hostServices, key)) continue;
          const provider = providerOf(key);
          if (!provider) continue;
          if (provider === entry) return [...path, entry.definition.id];
          if (path.includes(provider.definition.id)) continue;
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

    /**
     * Closes a plugin scope, waiting at most `disableTimeout`. A release that dies or hangs is
     * logged, and the manager moves on: the plugin is stopped either way.
     */
    const release = (entry: Entry, scope: Scope.Closeable, exit: Exit.Exit<unknown, unknown>) =>
      Effect.gen(function* () {
        const closing = yield* Effect.forkDetach(Scope.close(scope, exit));
        const outcome = yield* Effect.interruptible(Effect.timeoutOption(Fiber.await(closing), disableTimeout)).pipe(
          Effect.exit
        );
        if (Exit.isFailure(outcome) || Option.isNone(outcome.value)) {
          entry.log.error("plugin release still running in the background", {
            timeout: Duration.format(disableTimeout),
          });
        } else if (Exit.isFailure(outcome.value.value)) {
          entry.log.error("plugin release failed", { error: describe(Cause.squash(outcome.value.value.cause)) });
        }
      });

    const enableEntry = (entry: Entry): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (entry.state === "enabled") return;
        entry.wanted = true;
        const waitingFor = missingServices(entry);
        if (waitingFor.length > 0) {
          const cycle = cycleThrough(entry);
          if (cycle) return fail(entry, "cycle", `dependency cycle: ${cycle.join(" -> ")}`);
          if (entry.state !== "waiting") entry.log.info("plugin waiting for services", { waitingFor });
          const { suspendedBy } = entry;
          return setState(entry, "waiting", { waitingFor, ...(suspendedBy === undefined ? {} : { suspendedBy }) });
        }

        setState(entry, "enabling");
        const scope = yield* Scope.make();
        // `definePlugin` checked at compile time that `enable` only needs Scope, Plugin and the
        // services listed in `requires`; `contextFor` provides exactly those keys at runtime.
        const enable = entry.definition.enable as Effect.Effect<
          Context.Context<never> | void,
          unknown,
          Scope.Scope | Plugin
        >;
        // A fiber of its own: the timeout and an interrupted caller stop waiting on it without
        // waiting for it to stop, which an uninterruptible acquire would block.
        const running = yield* Effect.forkDetach(
          enable.pipe(Scope.provide(scope), Effect.provideContext(contextFor(entry))),
          {
            uninterruptible: false,
          }
        );
        const outcome = yield* Effect.interruptible(Effect.timeoutOption(Fiber.await(running), enableTimeout)).pipe(
          Effect.exit
        );

        if (Exit.isFailure(outcome) || Option.isNone(outcome.value)) {
          // Stop the plugin, then release what it acquired, in the background.
          yield* Effect.forkDetach(Effect.andThen(Fiber.interrupt(running), Scope.close(scope, Exit.void)));
          return Exit.isFailure(outcome)
            ? fail(entry, "interrupted", "the caller was interrupted while enable was running")
            : fail(entry, "timeout", `enable did not finish within ${Duration.format(enableTimeout)}`);
        }
        const exit = outcome.value.value;
        if (Exit.isFailure(exit)) {
          yield* release(entry, scope, exit);
          return fail(entry, "error", describe(Cause.squash(exit.cause)));
        }
        const provided: Context.Context<never> = exit.value ?? Context.empty();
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
        yield* startWaiting();
      });

    /** Starts the waiting plugins whose services are now all available. */
    const startWaiting = (): Effect.Effect<void> =>
      Effect.suspend(() => {
        const ready = [...entries.values()].find(
          entry => entry.state === "waiting" && entry.wanted && missingServices(entry).length === 0
        );
        // `enableEntry` starts the next ones once this one is enabled.
        return ready ? enableEntry(ready) : Effect.void;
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
          if ("explicit" in cause) setState(entry, "disabled");
          return;
        }
        for (const other of entries.values()) {
          if (other.state === "enabled" && requiredServices(other).some(({ key }) => provides(entry, key))) {
            yield* disableEntry(other, { suspendedBy: entry.definition.id });
          }
        }
        const scope = entry.scope;
        delete entry.scope;
        delete entry.provided;
        if ("suspendedBy" in cause) {
          const waitingFor = requiredServices(entry)
            .map(({ key }) => key)
            .filter(key => provides(entries.get(cause.suspendedBy) ?? entry, key));
          setState(entry, "waiting", { waitingFor, suspendedBy: cause.suspendedBy });
        } else {
          setState(entry, "disabled");
        }
        if (scope) yield* release(entry, scope, Exit.void);
        entry.log.info("plugin disabled", "suspendedBy" in cause ? { suspendedBy: cause.suspendedBy } : undefined);
      });

    const validate = (definition: PluginDefinition): Effect.Effect<void, InvalidPlugin | ServiceConflict> =>
      Effect.gen(function* () {
        const { id } = definition;
        if (!isPluginId(id)) return yield* new InvalidPlugin({ id, reason: "the id must be kebab-case" });
        for (const service of definition.provides) {
          const { key } = service;
          if (key === Plugin.key) return yield* new InvalidPlugin({ id, reason: `"${key}" is reserved to the host` });
          if (holds(hostServices, key)) {
            return yield* new ServiceConflict({ service: key, providedBy: "the host", plugin: id });
          }
          const other = providerOf(key);
          if (other) return yield* new ServiceConflict({ service: key, providedBy: other.definition.id, plugin: id });
        }
      });

    return {
      list: Effect.sync(() => [...entries.values()].map(toStatus)),
      status: id => find(id).pipe(Effect.map(toStatus)),
      register: definition =>
        serialized(
          Effect.gen(function* () {
            if (entries.has(definition.id)) return yield* new DuplicatePlugin({ id: definition.id });
            yield* validate(definition);
            const entry: Entry = { definition, log: logger(definition.id), state: "registered", wanted: true };
            entries.set(definition.id, entry);
            return toStatus(entry);
          })
        ),
      unregister: id =>
        serialized(
          Effect.gen(function* () {
            const entry = yield* find(id);
            yield* disableEntry(entry, { explicit: true });
            entries.delete(id);
          })
        ),
      enable: id => serialized(find(id).pipe(Effect.tap(enableEntry), Effect.map(toStatus))),
      disable: id =>
        serialized(
          find(id).pipe(
            Effect.tap(entry => disableEntry(entry, { explicit: true })),
            Effect.map(toStatus)
          )
        ),
      // Suspended: the order is computed when the operation runs, not when the manager is made.
      enableAll: serialized(
        Effect.suspend(() =>
          Effect.forEach(
            ordered().filter(entry => entry.wanted && entry.state !== "failed"),
            enableEntry,
            { discard: true }
          )
        )
      ),
      disableAll: serialized(
        Effect.suspend(() =>
          Effect.forEach(ordered().toReversed(), entry => disableEntry(entry, { shutdown: true }), { discard: true })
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
    messages.push(current instanceof Error ? current.message : stringify(current));
    current = current instanceof Error ? current.cause : undefined;
  }
  return messages.join(": ");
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

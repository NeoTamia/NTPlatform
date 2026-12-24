/**
 * Plugin registry and lifecycle.
 *
 * Plugins can be registered and unregistered while the host runs. Enabling runs the plugin's
 * `enable` Effect in a scope of its own, with the services its providers expose; disabling closes
 * that scope, which releases everything the plugin acquired in reverse order. Lifecycle operations
 * run one at a time.
 *
 * @module
 */
import { Plugin, type Logger, type PluginDefinition, type ServiceKey } from "@neotamia/ntplatform-sdk";
import { Cause, Context, Data, Duration, Effect, Exit, Layer, Option, Scope, Semaphore } from "effect";

export type PluginState = "registered" | "enabling" | "enabled" | "disabled" | "failed";

export interface PluginStatus {
  readonly id: string;
  readonly name: string;
  readonly state: PluginState;
  /** Why the plugin failed. */
  readonly error?: string;
  /**
   * Provider whose disabling suspended this plugin. A suspended plugin comes back as soon as a
   * provider of the services it requires is enabled again.
   */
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

export class ServiceConflict extends Data.TaggedError("ServiceConflict")<{
  readonly service: string;
  readonly providedBy: string;
  readonly plugin: string;
}> {
  override get message(): string {
    return `"${this.plugin}" provides "${this.service}", which "${this.providedBy}" already provides`;
  }
}

class MissingService extends Data.TaggedError("MissingService")<{ readonly service: string }> {
  override get message(): string {
    return `requires "${this.service}", which no enabled plugin provides`;
  }
}

class EnableTimeout extends Data.TaggedError("EnableTimeout")<{ readonly duration: Duration.Duration }> {
  override get message(): string {
    return `enable did not finish within ${Duration.format(this.duration)}`;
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
  /** How long `enable` may run before it is interrupted. Defaults to 10 seconds. */
  readonly enableTimeout?: Duration.Input;
}

export interface PluginManagerShape {
  readonly list: Effect.Effect<readonly PluginStatus[]>;
  readonly status: (id: string) => Effect.Effect<PluginStatus, UnknownPlugin>;
  /** Adds a plugin in the `registered` state. */
  readonly register: (definition: PluginDefinition) => Effect.Effect<PluginStatus, DuplicatePlugin | ServiceConflict>;
  /** Disables a plugin (suspending its dependents), then forgets it. */
  readonly unregister: (id: string) => Effect.Effect<void, UnknownPlugin>;
  /** Enables a plugin. A failure is reported in the returned status, not as an error. */
  readonly enable: (id: string) => Effect.Effect<PluginStatus, UnknownPlugin>;
  /** Disables a plugin and suspends the plugins that require its services. */
  readonly disable: (id: string) => Effect.Effect<PluginStatus, UnknownPlugin>;
  /** Enables every `registered` plugin, providers before the plugins that require them. */
  readonly enableAll: Effect.Effect<void>;
  /** Disables every plugin, dependents before their providers. */
  readonly disableAll: Effect.Effect<void>;
}

export class PluginManager extends Context.Service<PluginManager, PluginManagerShape>()("ntplatform/PluginManager") {
  /** The manager disables every plugin when the layer is released. */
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
  error?: string;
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
    const hostProvides = (service: ServiceKey) => Option.isSome(Context.getOption(service)(hostServices));
    const entries = new Map<string, Entry>();
    const lock = yield* Semaphore.make(1);
    const serialized = lock.withPermits(1);
    const enableTimeout = Duration.fromInputUnsafe(options.enableTimeout ?? "10 seconds");
    const logger = options.logger ?? consoleLogger;

    const toStatus = ({ definition, state, error, suspendedBy }: Entry): PluginStatus => ({
      id: definition.id,
      name: definition.name,
      state,
      ...(error === undefined ? {} : { error }),
      ...(suspendedBy === undefined ? {} : { suspendedBy }),
    });

    const find = (id: string): Effect.Effect<Entry, UnknownPlugin> => {
      const entry = entries.get(id);
      return entry ? Effect.succeed(entry) : Effect.fail(new UnknownPlugin({ id }));
    };

    const provides = (entry: Entry, key: string) => entry.definition.provides.some(service => service.key === key);
    const enabledProvider = (key: string) =>
      [...entries.values()].find(entry => entry.state === "enabled" && provides(entry, key));

    const fail = (entry: Entry, error: unknown) => {
      entry.state = "failed";
      entry.error = describe(error);
      entry.log.error("plugin failed", { error: entry.error });
    };

    const available = (service: ServiceKey) => hostProvides(service) || enabledProvider(service.key) !== undefined;

    /** The plugin's own services, merged with the host services and what its providers expose. */
    const contextFor = (entry: Entry): Effect.Effect<Context.Context<Plugin>, MissingService> => {
      let context: Context.Context<Plugin> = Context.merge(
        hostServices,
        Context.make(Plugin, { id: entry.definition.id, log: entry.log })
      );
      for (const service of entry.definition.requires) {
        if (hostProvides(service)) continue;
        const { key } = service;
        const provided = enabledProvider(key)?.provided;
        if (!provided) return Effect.fail(new MissingService({ service: key }));
        context = Context.merge(context, provided);
      }
      return Effect.succeed(context);
    };

    /** Providers before the plugins that require them, registration order otherwise. */
    const ordered = (): Entry[] => {
      const order: Entry[] = [];
      const visited = new Set<Entry>();
      const visit = (entry: Entry) => {
        if (visited.has(entry)) return;
        visited.add(entry);
        for (const { key } of entry.definition.requires) {
          const provider = [...entries.values()].find(other => provides(other, key));
          if (provider) visit(provider);
        }
        order.push(entry);
      };
      for (const entry of entries.values()) visit(entry);
      return order;
    };

    const enableEntry = (entry: Entry): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (entry.state === "enabled") return;
        const context = yield* contextFor(entry);
        entry.state = "enabling";
        delete entry.error;
        delete entry.suspendedBy;
        const scope = yield* Scope.make();
        // `definePlugin` checked at compile time that `enable` only needs Scope, Plugin and the
        // services listed in `requires`; the merged context provides those keys at runtime.
        const enable = entry.definition.enable as Effect.Effect<
          Context.Context<never> | void,
          unknown,
          Scope.Scope | Plugin
        >;
        const exit = yield* enable.pipe(
          Effect.timeoutOrElse({
            duration: enableTimeout,
            orElse: () => Effect.fail(new EnableTimeout({ duration: enableTimeout })),
          }),
          Scope.provide(scope),
          Effect.provideContext(context),
          Effect.exit
        );
        if (Exit.isFailure(exit)) {
          yield* Scope.close(scope, exit);
          return fail(entry, Cause.squash(exit.cause));
        }
        entry.scope = scope;
        entry.provided = exit.value ?? Context.empty();
        entry.state = "enabled";
        entry.log.info("plugin enabled");
        yield* resumeDependents(entry);
      }).pipe(Effect.catchTag("MissingService", error => Effect.sync(() => fail(entry, error))));

    /** Brings back the suspended plugins whose required services are all available again. */
    const resumeDependents = (provider: Entry): Effect.Effect<void> =>
      Effect.forEach(
        [...entries.values()].filter(
          entry =>
            entry.state === "disabled" &&
            entry.suspendedBy !== undefined &&
            entry.definition.requires.some(({ key }) => provides(provider, key)) &&
            entry.definition.requires.every(available)
        ),
        enableEntry,
        { discard: true }
      );

    /** Disables the plugins that require this one first, then closes its scope. */
    const disableEntry = (entry: Entry, suspendedBy?: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (entry.state !== "enabled") {
          // An explicit disable keeps a suspended or failed plugin off.
          if (suspendedBy === undefined) {
            entry.state = "disabled";
            delete entry.suspendedBy;
          }
          return;
        }
        for (const other of entries.values()) {
          if (other.state === "enabled" && other.definition.requires.some(({ key }) => provides(entry, key))) {
            yield* disableEntry(other, entry.definition.id);
          }
        }
        entry.state = "disabled";
        if (suspendedBy !== undefined) entry.suspendedBy = suspendedBy;
        const scope = entry.scope;
        delete entry.scope;
        delete entry.provided;
        if (scope) yield* Scope.close(scope, Exit.void);
        entry.log.info("plugin disabled", suspendedBy === undefined ? undefined : { suspendedBy });
      });

    return {
      list: Effect.sync(() => [...entries.values()].map(toStatus)),
      status: id => find(id).pipe(Effect.map(toStatus)),
      register: definition =>
        serialized(
          Effect.gen(function* () {
            if (entries.has(definition.id)) return yield* new DuplicatePlugin({ id: definition.id });
            for (const service of definition.provides) {
              const { key } = service;
              if (hostProvides(service)) {
                return yield* new ServiceConflict({ service: key, providedBy: "the host", plugin: definition.id });
              }
              const other = [...entries.values()].find(entry => provides(entry, key));
              if (other) {
                return yield* new ServiceConflict({
                  service: key,
                  providedBy: other.definition.id,
                  plugin: definition.id,
                });
              }
            }
            const entry: Entry = { definition, log: logger(definition.id), state: "registered" };
            entries.set(definition.id, entry);
            return toStatus(entry);
          })
        ),
      unregister: id =>
        serialized(
          Effect.gen(function* () {
            const entry = yield* find(id);
            yield* disableEntry(entry);
            entries.delete(id);
          })
        ),
      enable: id => serialized(find(id).pipe(Effect.tap(enableEntry), Effect.map(toStatus))),
      disable: id =>
        serialized(
          find(id).pipe(
            Effect.tap(entry => disableEntry(entry)),
            Effect.map(toStatus)
          )
        ),
      // Suspended: the order is computed when the operation runs, not when the manager is made.
      enableAll: serialized(
        Effect.suspend(() =>
          Effect.forEach(
            ordered().filter(entry => entry.state === "registered"),
            enableEntry,
            { discard: true }
          )
        )
      ),
      disableAll: serialized(
        Effect.suspend(() => Effect.forEach(ordered().toReversed(), entry => disableEntry(entry), { discard: true }))
      ),
    };
  });

/** Message of an error and of its causes. */
function describe(error: unknown): string {
  const messages: string[] = [];
  for (let current: unknown = error; current !== undefined;) {
    messages.push(current instanceof Error ? current.message : String(current));
    current = current instanceof Error ? current.cause : undefined;
  }
  return messages.join(": ");
}

function consoleLogger(pluginId: string): Logger {
  const write = (level: "info" | "warn" | "error") => (message: string, data?: Readonly<Record<string, unknown>>) =>
    console[level](JSON.stringify({ time: new Date().toISOString(), level, plugin: pluginId, message, ...data }));
  return { info: write("info"), warn: write("warn"), error: write("error") };
}

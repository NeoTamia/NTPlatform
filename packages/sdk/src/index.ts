/**
 * Public API that every NTPlatform plugin builds against.
 *
 * A plugin is an Effect that runs while the plugin is enabled. Its requirements are the services
 * it uses: {@link Plugin} (its id and logger), `Scope` (resources released when it is disabled) and
 * the services other plugins expose, listed in `requires`. It returns the `Context` of the
 * services it lists in `provides`. The host owns registration, ordering, enabling and releasing.
 *
 * @module
 */
import { isAbsolute } from "node:path";
import { Context, Effect, type Scope } from "effect";

/**
 * Structured logger given to each plugin, already tagged with the plugin id. It is how a plugin
 * explains a failure: the host logs and serves only the type of what a plugin's code throws, never
 * its message. Log scalar fields the plugin chose to share, never a raw error or a secret.
 *
 * The type of a tagged error is its `_tag`, shown as is in the logs and the admin API: give it a
 * static name (`StoreUnreachable`), never one built from data. A tag longer than 48 characters, or
 * with a run of 8 digits or 12 capitals, shows as `Error`.
 *
 * The host's default logger writes an `Error` among the fields, tagged or not and at any depth, as
 * `{ errorType }`: neither its message nor a tagged error's fields are written.
 */
export interface Logger {
  info(message: string, data?: Readonly<Record<string, unknown>>): void;
  warn(message: string, data?: Readonly<Record<string, unknown>>): void;
  error(message: string, data?: Readonly<Record<string, unknown>>): void;
}

/** Services the host gives every plugin. */
export class Plugin extends Context.Service<Plugin, { readonly id: string; readonly log: Logger }>()(
  "ntplatform/Plugin"
) {}

/** A service key, as plugins list it in `requires` and `provides`. */
// `Context.Key` is covariant in both parameters, so every key is a `Key<unknown, unknown>`.
export type ServiceKey = Context.Key<unknown, unknown>;

/** Identifier type of a service key. */
type IdOf<Key> = Key extends Context.Key<infer Id, unknown> ? Id : never;

/** What a plugin's `enable` must return: nothing, or the context of every service it provides. */
export type Provided<Provides extends readonly ServiceKey[]> = Provides["length"] extends 0
  ? void
  : Context.Context<IdOf<Provides[number]>>;

/** What a plugin's `enable` may use. */
export type Requirements<Requires extends readonly ServiceKey[]> = Scope.Scope | Plugin | IdOf<Requires[number]>;

/**
 * A plugin as the host stores it. Service types are erased here: the host only knows the keys at
 * runtime, `definePlugin` already checked them at compile time.
 */
export interface PluginDefinition {
  /** Kebab-case id, also the plugin's URL segment. */
  readonly id: string;
  readonly name: string;
  readonly requires: readonly ServiceKey[];
  readonly provides: readonly ServiceKey[];
  /** Absolute path of the folder drizzle-kit generates the plugin's migrations into. */
  readonly migrations?: string;
  readonly enable: Effect.Effect<Context.Context<never> | void, unknown, unknown>;
}

/** A plugin id: kebab-case, starting with a letter. It is also a URL segment. */
// The `u` flag lets Effect Schema carry the pattern into generated JSON Schemas.
export const PLUGIN_ID_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/u;

/** Longest plugin id accepted. */
export const PLUGIN_ID_MAX_LENGTH = 64;

/** Whether `id` is a valid plugin id: kebab-case, starting with a letter, at most 64 characters. */
export const isPluginId = (id: string): boolean => id.length <= PLUGIN_ID_MAX_LENGTH && PLUGIN_ID_PATTERN.test(id);

/** Longest Postgres identifier, in bytes: longer names are silently truncated, not rejected. */
const MAX_IDENTIFIER_BYTES = 63;

/**
 * Postgres schema of a plugin: `plugin_` followed by its id with `_` for `-`. Plugin ids hold no
 * `_`, so two plugins never share a schema. A plugin with migrations needs an id short enough for
 * this name to fit in a Postgres identifier.
 *
 * @throws Error when the id is not a plugin id, or the name is longer than a Postgres identifier.
 */
export function pluginSchemaName(pluginId: string): string {
  if (!isPluginId(pluginId)) throw new Error(`Invalid plugin id "${pluginId}": use kebab-case`);
  const name = `plugin_${pluginId.replaceAll("-", "_")}`;
  if (new TextEncoder().encode(name).length > MAX_IDENTIFIER_BYTES) {
    throw new Error(`Plugin id "${pluginId}" is too long for a database schema name (${MAX_IDENTIFIER_BYTES} bytes)`);
  }
  return name;
}

/** `enable` may be omitted only when the plugin provides nothing. */
type EnableField<
  Requires extends readonly ServiceKey[],
  Provides extends readonly ServiceKey[],
> = Provides["length"] extends 0
  ? { readonly enable?: Effect.Effect<void, unknown, Requirements<Requires>> }
  : { readonly enable: Effect.Effect<Provided<Provides>, unknown, Requirements<Requires>> };

/**
 * Declares a plugin. The compiler checks that `enable` only uses the services listed in
 * `requires` and returns every service listed in `provides`.
 *
 * A plugin with `migrations` has them run by the host, in the `migrating` state, before each enable.
 *
 * @throws Error when the id is not kebab-case, or `migrations` is not an absolute path or comes
 * with an id too long for a schema name.
 */
export function definePlugin<
  const Requires extends readonly ServiceKey[] = [],
  const Provides extends readonly ServiceKey[] = [],
>(
  definition: {
    readonly id: string;
    readonly name: string;
    readonly requires?: Requires;
    readonly provides?: Provides;
    readonly migrations?: string;
  } & EnableField<Requires, Provides>
): PluginDefinition {
  if (!isPluginId(definition.id)) throw new Error(`Invalid plugin id "${definition.id}": use kebab-case`);
  const { migrations } = definition;
  if (migrations !== undefined && !isAbsolute(migrations)) {
    throw new Error(`Invalid migrations folder "${migrations}" of plugin "${definition.id}": use an absolute path`);
  }
  // A plugin with migrations owns a schema named after its id: check the name fits now.
  if (migrations !== undefined) pluginSchemaName(definition.id);
  return {
    id: definition.id,
    name: definition.name,
    requires: definition.requires ?? [],
    provides: definition.provides ?? [],
    ...(migrations === undefined ? {} : { migrations }),
    enable: definition.enable ?? Effect.void,
  };
}

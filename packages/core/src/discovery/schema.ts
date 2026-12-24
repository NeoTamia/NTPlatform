/**
 * Runtime checks of what a plugin package declares (its `package.json`) and exports (its module).
 *
 * @module
 */
import { isPluginId, type PluginDefinition, type ServiceKey } from "@neotamia/ntplatform-sdk";
import { Context, Effect, Schema } from "effect";

const PluginId = Schema.String.check(Schema.makeFilter(isPluginId, { expected: "a kebab-case plugin id" }));

/**
 * The `ntplatform` field of a plugin package's `package.json`:
 *
 * ```json
 * { "ntplatform": { "id": "greeter", "plugin": "./src/plugin.ts" } }
 * ```
 *
 * The id is declared here so that the allowlist is checked before any code of the package runs.
 */
export const PluginManifest = Schema.Struct({
  version: Schema.optionalKey(Schema.String),
  ntplatform: Schema.Struct({
    id: PluginId,
    /** Module, relative to the package directory, that default-exports the plugin. */
    plugin: Schema.NonEmptyString,
  }),
});
export type PluginManifest = typeof PluginManifest.Type;

/** Whether a parsed `package.json` declares an NTPlatform plugin at all. */
export const declaresPlugin = (json: unknown): boolean =>
  typeof json === "object" && json !== null && "ntplatform" in json;

const ServiceKeySchema = Schema.declare((value: unknown): value is ServiceKey => Context.isKey(value), {
  expected: "a service key",
});

// The success type of `enable` cannot be checked before it runs: `definePlugin` checks it at
// compile time, so an Effect is all that can be asked of the value here.
const isEnable = (value: unknown): value is PluginDefinition["enable"] => Effect.isEffect(value);

/** A plugin definition, as `definePlugin` returns it. */
// The manager's `register` checks the id itself, and the loader checks it equals the manifest's.
export const PluginDefinitionSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.NonEmptyString,
  requires: Schema.Array(ServiceKeySchema),
  provides: Schema.Array(ServiceKeySchema),
  enable: Schema.declare(isEnable, { expected: "an Effect" }),
});

export const decodeManifest = Schema.decodeUnknownEffect(PluginManifest);

export const decodeDefinition: (value: unknown) => Effect.Effect<PluginDefinition, Schema.SchemaError> =
  Schema.decodeUnknownEffect(PluginDefinitionSchema);

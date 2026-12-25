/**
 * Runtime check of what a plugin module exports. The `package.json` side is the SDK's
 * `@neotamia/ntplatform-sdk/manifest`, shared with the dashboard build.
 *
 * @module
 */
import type { PluginDefinition, ServiceKey } from "@neotamia/ntplatform-sdk";
import { Context, Effect, Schema } from "effect";

const ServiceKeySchema = Schema.declare((value: unknown): value is ServiceKey => Context.isKey(value), {
  expected: "a service key",
});

// The success type of `enable` cannot be checked before it runs: `definePlugin` checks it at
// compile time, so an Effect is all that can be asked of the value here.
const isEnable = (value: unknown): value is PluginDefinition["enable"] => Effect.isEffect(value);

/**
 * A plugin definition, as `definePlugin` returns it. The manager's `register` checks the id and
 * the reserved keys, and the loader checks that the id is the manifest's.
 */
export const PluginDefinitionSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.NonEmptyString,
  requires: Schema.Array(ServiceKeySchema),
  provides: Schema.Array(ServiceKeySchema),
  migrations: Schema.optionalKey(Schema.String),
  enable: Schema.declare(isEnable, { expected: "an Effect" }),
});

const validateDefinition = Schema.decodeUnknownEffect(PluginDefinitionSchema);

/**
 * Checks the definition's shape and keeps every key, also those this schema does not know: the
 * manager reads the definition as the SDK defines it, which may have grown.
 */
export const decodeDefinition = (value: unknown): Effect.Effect<PluginDefinition, Schema.SchemaError> =>
  validateDefinition(value).pipe(
    // The decode succeeded, so `value` is an object: its own keys are kept, the checked ones win.
    Effect.map(checked => Object.assign({}, value as Readonly<Record<string, unknown>>, checked))
  );

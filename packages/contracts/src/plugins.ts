/**
 * Admin API contract: plugin statuses and the routes that read and change them.
 *
 * The schemas are Effect schemas. Elysia does not accept them as they are: use the `*Standard`
 * exports, which add Standard Schema (validation) and Standard JSON Schema (OpenAPI) on top.
 *
 * @module
 */
import { standard } from "@neotamia/ntplatform-sdk/schema";
import { Schema } from "effect";

export { standard };

export const PluginStateSchema = Schema.Literals([
  "registered",
  "migrating",
  "enabling",
  "enabled",
  "waiting",
  "disabled",
  "failed",
]);

export const FailureReasonSchema = Schema.Literals([
  "error",
  "timeout",
  "interrupted",
  "contract",
  "cycle",
  "migration",
  "locked",
  "pending",
]);

export const PluginFailureSchema = Schema.Struct({
  reason: FailureReasonSchema,
  /**
   * What happened, as the host words it from the reason: never the text of what the plugin's code
   * threw, which may carry a path, a secret or user data.
   */
  message: Schema.String,
  /**
   * Set (to true) by a host whose `message` is always its own text. A host from before it put the
   * text of what the plugin threw in the message of `error` and `migration` failures: a client
   * shows that message only with this marker.
   */
  hostMessage: Schema.optionalKey(Schema.Literal(true)),
  /**
   * The type of what the plugin's code failed with, when it failed with an error (`error`,
   * `migration`): the tag of a tagged error, the class of a standard one, otherwise `Error` or
   * `UnknownError`. Never the plugin's message.
   */
  errorType: Schema.optionalKey(Schema.String),
});

/** A deprecated API version, as dates in ISO 8601. */
export const ApiDeprecationSchema = Schema.Struct({
  since: Schema.String,
  sunset: Schema.optionalKey(Schema.String),
  link: Schema.optionalKey(Schema.String),
  sunsetLink: Schema.optionalKey(Schema.String),
});

/** A major API version a plugin serves under `/api/plugins/<id>/v<version>`. */
export const ApiVersionSchema = Schema.Struct({
  version: Schema.Int,
  deprecated: Schema.optionalKey(ApiDeprecationSchema),
});

export const PluginStatusSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  state: PluginStateSchema,
  /** Set when the plugin is `failed`. */
  failure: Schema.optionalKey(PluginFailureSchema),
  /** Set when the plugin is `waiting`: the required services that are not available yet. */
  waitingFor: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Set when a `waiting` plugin was running until this provider was disabled or unregistered. */
  suspendedBy: Schema.optionalKey(Schema.String),
  /** The API versions the plugin mounted, lowest first. Only while it is enabled. */
  versions: Schema.optionalKey(Schema.Array(ApiVersionSchema)),
});

export const PluginStatusListSchema = Schema.Array(PluginStatusSchema);

export const PluginIdParamsSchema = Schema.Struct({ id: Schema.String });

export const PluginStatusStandard = standard(PluginStatusSchema);
export const PluginStatusListStandard = standard(PluginStatusListSchema);
export const PluginIdParamsStandard = standard(PluginIdParamsSchema);

export type PluginState = typeof PluginStateSchema.Type;
export type FailureReason = typeof FailureReasonSchema.Type;
export type PluginFailure = typeof PluginFailureSchema.Type;
export type PluginStatus = typeof PluginStatusSchema.Type;
export type ApiVersion = typeof ApiVersionSchema.Type;

/**
 * Admin API contract: plugin statuses and the routes that read and change them.
 *
 * The schemas are Effect schemas. Elysia does not accept them as they are: use the `*Standard`
 * exports, which add Standard Schema (validation) and Standard JSON Schema (OpenAPI) on top.
 *
 * @module
 */
import { Schema } from "effect";

/** Wraps an Effect schema so that Elysia validates with it and OpenAPI documents it. */
export const standard = <S extends Schema.Top & Schema.ConstraintDecoder<unknown>>(self: S) =>
  Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(self));

export const PluginStateSchema = Schema.Literals([
  "registered",
  "enabling",
  "enabled",
  "waiting",
  "disabled",
  "failed",
]);

export const FailureReasonSchema = Schema.Literals(["error", "timeout", "interrupted", "contract", "cycle"]);

export const PluginFailureSchema = Schema.Struct({ reason: FailureReasonSchema, message: Schema.String });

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
});

export const PluginStatusListSchema = Schema.Array(PluginStatusSchema);

export const PluginIdParamsSchema = Schema.Struct({ id: Schema.String });

// RFC 9457 problem document. `code` is the stable token clients dispatch on, `type` its slug and
// `title` its summary; `detail` only describes this occurrence. Extension members are allowed.
export const ApiProblemSchema = Schema.Struct({
  type: Schema.String,
  code: Schema.String,
  title: Schema.String,
  status: Schema.Int,
  detail: Schema.optionalKey(Schema.String),
  instance: Schema.optionalKey(Schema.String),
  requestId: Schema.optionalKey(Schema.String),
});

export const PluginStatusStandard = standard(PluginStatusSchema);
export const PluginStatusListStandard = standard(PluginStatusListSchema);
export const PluginIdParamsStandard = standard(PluginIdParamsSchema);
export const ApiProblemStandard = standard(ApiProblemSchema);

export type PluginState = typeof PluginStateSchema.Type;
export type FailureReason = typeof FailureReasonSchema.Type;
export type PluginFailure = typeof PluginFailureSchema.Type;
export type PluginStatus = typeof PluginStatusSchema.Type;
export type ApiProblem = typeof ApiProblemSchema.Type;

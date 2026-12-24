/**
 * Schema helpers shared by plugins, the host and the dashboard.
 *
 * @module
 */
import { Schema } from "effect";

/**
 * Wraps an Effect schema so that Elysia validates with it (Standard Schema) and OpenAPI documents
 * it (Standard JSON Schema). Elysia does not accept a raw Effect schema.
 */
export const standard = <S extends Schema.Top & Schema.ConstraintDecoder<unknown>>(self: S) =>
  Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(self));

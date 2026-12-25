/**
 * Admin API contract: the plugin packages the host could not load (`/api/v1/plugin-load-failures`).
 *
 * A package that is refused, has an invalid manifest or does not import never becomes a plugin, so
 * it has no status in `/api/v1/plugins`. Each failure names the package by where it was found, never
 * by an absolute path on the host, and carries a message the host wrote: never the raw error of an
 * import (a module may throw anything) nor a stack.
 *
 * @module
 */
import { standard } from "@neotamia/ntplatform-sdk/schema";
import { Schema } from "effect";

/** Why the loader did not load a package: the tag of its error. */
export const PluginLoadErrorSchema = Schema.Literals([
  /** The `package.json` is missing, is not JSON, or its `ntplatform` field is invalid. */
  "InvalidManifest",
  /** The package is not on the allowlist: its code was not run. */
  "NotAllowed",
  /** Importing the plugin module threw, or did not finish in time. */
  "ImportFailed",
  /** The module does not default-export the plugin its manifest declares. */
  "InvalidPluginExport",
  /** Another plugin is registered under the same id. */
  "DuplicatePlugin",
  /** The manager refused the plugin's definition. */
  "InvalidPlugin",
  /** The plugin provides a service another plugin already provides. */
  "ServiceConflict",
  /** An upgrade named a plugin that is not installed. */
  "UnknownPlugin",
  /** The new version of a running plugin did not start. */
  "ReplaceFailed",
  /** A directory or file could not be read. */
  "FileSystemError",
]);

/**
 * Where the package was found: `directory` for the plugins directory, `dependency` for the host's
 * dependencies, `path` for a package installed from anywhere else.
 */
export const PluginLoadSourceSchema = Schema.Literals(["directory", "dependency", "path"]);

export const PluginLoadFailureSchema = Schema.Struct({
  source: PluginLoadSourceSchema,
  /**
   * The package: its path relative to the plugins directory (`greeter`, `@acme/notes`, `.` for the
   * directory itself), its dependency name, or the last segment of its path.
   */
  package: Schema.String,
  /** The plugin id the package declares, when the loader got that far. */
  pluginId: Schema.optionalKey(Schema.String),
  error: PluginLoadErrorSchema,
  /**
   * Whether a plugin is installed from this package: its new files failed (an upgrade, a file
   * saved with an error), while the version that loaded before still has its status in
   * `/api/v1/plugins`.
   */
  installed: Schema.Boolean,
  /** What went wrong, for an admin to read. */
  message: Schema.String,
  /** When the package started failing with this error, in ISO 8601. */
  since: Schema.String,
});

export const PluginLoadFailureListSchema = Schema.Array(PluginLoadFailureSchema);

export const PluginLoadFailureListStandard = standard(PluginLoadFailureListSchema);

export type PluginLoadError = typeof PluginLoadErrorSchema.Type;
export type PluginLoadSource = typeof PluginLoadSourceSchema.Type;
export type PluginLoadFailure = typeof PluginLoadFailureSchema.Type;

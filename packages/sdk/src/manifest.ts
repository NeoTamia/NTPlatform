/**
 * The `ntplatform` field a plugin package declares in its `package.json`. The back-end loader and
 * the dashboard build read the same field, with this schema:
 *
 * ```json
 * { "ntplatform": { "id": "greeter", "plugin": "./src/plugin.ts", "dashboard": "./dashboard" } }
 * ```
 *
 * The id is declared here so that allowlists and duplicate checks run before any code of the
 * package does. Paths are relative to the package directory, and readers must check that they
 * resolve inside it.
 *
 * @module
 */
import { Schema } from "effect";
import { isPluginId } from "./index";

const PluginId = Schema.String.check(Schema.makeFilter(isPluginId, { expected: "a kebab-case plugin id" }));

const Entries = Schema.Struct({
  id: PluginId,
  /** Module that default-exports the plugin definition (`definePlugin`). */
  plugin: Schema.optionalKey(Schema.NonEmptyString),
  /** Directory of the Nuxt layer that adds the plugin's dashboard pages. */
  dashboard: Schema.optionalKey(Schema.NonEmptyString),
});

export const PluginManifest = Entries.check(
  Schema.makeFilter(
    (manifest: typeof Entries.Type) => manifest.plugin !== undefined || manifest.dashboard !== undefined,
    { expected: "a plugin or a dashboard entry" }
  )
);
export type PluginManifest = typeof PluginManifest.Type;

/** The parts of a `package.json` that matter to NTPlatform. */
export const PluginPackage = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  version: Schema.optionalKey(Schema.String),
  ntplatform: PluginManifest,
});
export type PluginPackage = typeof PluginPackage.Type;

/** Whether a parsed `package.json` declares an NTPlatform plugin at all (valid or not). */
export const declaresPlugin = (json: unknown): boolean =>
  typeof json === "object" && json !== null && "ntplatform" in json;

export const decodePluginPackage = Schema.decodeUnknownEffect(PluginPackage);
export const decodePluginPackageSync = Schema.decodeUnknownSync(PluginPackage);

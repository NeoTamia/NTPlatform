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
import { Effect, Schema } from "effect";
import { PLUGIN_ID_MAX_LENGTH, PLUGIN_ID_PATTERN } from "./index";

const PluginId = Schema.String.check(Schema.isPattern(PLUGIN_ID_PATTERN), Schema.isMaxLength(PLUGIN_ID_MAX_LENGTH));

/** Whether `path` is relative and cannot leave the package by itself (readers still resolve links). */
const isPackagePath = (path: string): boolean =>
  path.trim() === path &&
  !path.includes("\\") &&
  !path.startsWith("/") &&
  !/^[a-z][a-z0-9+.-]*:/i.test(path) &&
  !path.split("/").includes("..") &&
  // Readers may resolve paths as URLs: no encoded segments, queries, fragments or control characters.
  !/[%?#]/.test(path) &&
  ![...path].some(character => (character.codePointAt(0) ?? 0) < 0x20 || character === "\u007f");

const PackagePath = Schema.NonEmptyString.check(
  Schema.makeFilter(isPackagePath, { expected: "a relative path inside the package" })
);

const Entries = Schema.Struct({
  id: PluginId,
  /** Module that default-exports the plugin definition (`definePlugin`). */
  plugin: Schema.optionalKey(PackagePath),
  /** Directory of the Nuxt layer that adds the plugin's dashboard pages. */
  dashboard: Schema.optionalKey(PackagePath),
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

// The rest of a `package.json` is free, but a typo in the `ntplatform` field must not pass
// silently: it is decoded on its own, refusing unknown keys.
const Outer = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  version: Schema.optionalKey(Schema.String),
  ntplatform: Schema.Unknown,
});
const strict = { onExcessProperty: "error" } as const;

/** The manifest schema as a JSON Schema, strict like the decoders. */
export const pluginManifestJsonSchema = () =>
  Schema.toJsonSchemaDocument(PluginManifest, { onExcessProperty: "error" });

export const decodePluginPackage = (input: unknown): Effect.Effect<PluginPackage, Schema.SchemaError> =>
  Effect.gen(function* () {
    const outer = yield* Schema.decodeUnknownEffect(Outer)(input);
    const ntplatform = yield* Schema.decodeUnknownEffect(PluginManifest)(outer.ntplatform, strict);
    return { ...outer, ntplatform };
  });

/** @throws SchemaError when the package does not declare a valid plugin. */
export const decodePluginPackageSync = (input: unknown): PluginPackage => {
  const outer = Schema.decodeUnknownSync(Outer)(input);
  return { ...outer, ntplatform: Schema.decodeUnknownSync(PluginManifest)(outer.ntplatform, strict) };
};

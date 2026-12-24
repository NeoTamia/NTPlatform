/**
 * Plugin discovery and hot install: `@neotamia/ntplatform-core/discovery`.
 *
 * @module
 */
export { BunModuleImporter, BunPluginFiles, BunPluginLoaderPorts, bunPluginLoader } from "./bun";
export {
  FileSystemError,
  ImportFailed,
  InvalidManifest,
  InvalidPluginExport,
  NotAllowed,
  type LoadError,
} from "./errors";
export {
  PluginLoader,
  makePluginLoader,
  type DiscoveryReport,
  type LoadFailure,
  type PluginAllowlist,
  type PluginLoaderOptions,
  type PluginLoaderShape,
  type PluginPackage,
} from "./loader";
export { ModuleImporter, PluginFiles, type ModuleImporterShape, type PluginFilesShape } from "./ports";
export { PluginDefinitionSchema, PluginManifest } from "./schema";

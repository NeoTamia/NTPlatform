/**
 * Plugin discovery and hot install: `@neotamia/ntplatform-core/discovery`. The Bun adapters of
 * its ports are in `@neotamia/ntplatform-core/discovery/bun`, so that this entry point loads no
 * filesystem or module-system code.
 *
 * @module
 */
export {
  FileSystemError,
  ImportFailed,
  ImportTimeout,
  InvalidManifest,
  InvalidPluginExport,
  NotAllowed,
  type LoadError,
} from "./errors";
export {
  PluginLoader,
  makePluginLoader,
  type DiscoveryReport,
  type InstallError,
  type InstalledPackage,
  type LoadFailure,
  type PluginAllowlist,
  type PluginLoaderOptions,
  type PluginLoaderShape,
  type RecordedLoadFailure,
  type UpgradeError,
} from "./loader";
export {
  ModuleImporter,
  PluginFiles,
  type LoadedModule,
  type ModuleImporterShape,
  type PluginFilesShape,
  type WatchListener,
} from "./ports";
export { PluginDefinitionSchema } from "./schema";

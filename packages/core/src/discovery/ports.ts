/**
 * Ports of the plugin loader: the filesystem it reads packages from and the module system it
 * loads plugin code with. `@neotamia/ntplatform-core/discovery/bun` implements them on Bun.
 *
 * @module
 */
import { Context, type Effect, type Option, type Scope } from "effect";
import type { FileSystemError, ImportFailed } from "./errors";

export interface WatchListener {
  /**
   * A file or directory below the watched directory was created, changed or removed. The path is
   * relative to the watched directory; it is empty when the change is about the directory itself.
   */
  readonly onChange: (relativePath: string) => void;
  /** The watcher stopped on its own (the directory was removed, or the system failed). */
  readonly onClose: (error?: FileSystemError) => void;
}

export interface PluginFilesShape {
  /** Real path of a file or directory (symbolic links resolved), or none when it does not exist. */
  readonly realPath: (path: string) => Effect.Effect<Option.Option<string>>;
  /** Whether the path is a regular file (after resolving symbolic links). */
  readonly isFile: (path: string) => Effect.Effect<boolean>;
  /** A digest of a file's contents, or none when it cannot be read. */
  readonly fingerprint: (path: string) => Effect.Effect<Option.Option<string>>;
  /** Names of the entries of a directory. */
  readonly readDirectory: (path: string) => Effect.Effect<readonly string[], FileSystemError>;
  /** Contents of a JSON file, parsed but not validated. */
  readonly readJson: (path: string) => Effect.Effect<unknown, FileSystemError>;
  /**
   * Directory of the package `name` as module resolution finds it from `directory`: the first
   * `node_modules/<name>` of `directory` or of one of its parents. None when it is not installed.
   */
  readonly resolvePackage: (name: string, directory: string) => Effect.Effect<Option.Option<string>>;
  /** Reports the changes below `directory` until the scope closes. */
  readonly watch: (directory: string, listener: WatchListener) => Effect.Effect<void, FileSystemError, Scope.Scope>;
}

export class PluginFiles extends Context.Service<PluginFiles, PluginFilesShape>()("ntplatform/PluginFiles") {}

/** A plugin module loaded in isolation from the other plugins and from its previous versions. */
export interface LoadedModule {
  /** The module's namespace. */
  readonly namespace: unknown;
  /** Real paths of the files the module and its imports were read from. */
  readonly files: readonly string[];
  /**
   * Drops the module and its imports, and closes what their code opened (timers, servers,
   * sockets). Call it once the plugin it defines no longer runs. Idempotent.
   */
  readonly release: Effect.Effect<void>;
}

export interface ModuleImporterShape {
  /**
   * Imports a module by its absolute path, with fresh copies of its imports. `onUncaught` gets the
   * errors that the module's code throws or rejects outside of a call from the host.
   */
  readonly load: (path: string, onUncaught: (error: unknown) => void) => Effect.Effect<LoadedModule, ImportFailed>;
}

export class ModuleImporter extends Context.Service<ModuleImporter, ModuleImporterShape>()(
  "ntplatform/ModuleImporter"
) {}

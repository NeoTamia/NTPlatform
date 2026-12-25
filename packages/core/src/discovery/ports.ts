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

/** What a file holds, and when it was last written. */
export interface Fingerprint {
  readonly digest: string;
  /** Last modification, in milliseconds since the epoch. */
  readonly modifiedAt: number;
  /**
   * Last change of the file's status (ctime), in milliseconds since the epoch. A write changes it
   * too, and no tool can set it back, unlike `modifiedAt` (`touch -d`, `rsync -t`).
   */
  readonly changedAt: number;
}

export interface PluginFilesShape {
  /** Real path of a file or directory (symbolic links resolved), or none when it does not exist. */
  readonly realPath: (path: string) => Effect.Effect<Option.Option<string>>;
  /** Whether the path is a regular file (after resolving symbolic links). */
  readonly isFile: (path: string) => Effect.Effect<boolean>;
  /** Whether the path is a directory (after resolving symbolic links). */
  readonly isDirectory: (path: string) => Effect.Effect<boolean>;
  /**
   * What identifies the directory or file itself (device, inode, creation time), or none when it does not
   * exist: it changes when the path is removed and created again, or another one is renamed onto it.
   */
  readonly identity: (path: string) => Effect.Effect<Option.Option<string>>;
  /** A digest of a file's contents and its times, or none when it cannot be read. */
  readonly fingerprint: (path: string) => Effect.Effect<Option.Option<Fingerprint>>;
  /** Names of the entries of a directory. */
  readonly readDirectory: (path: string) => Effect.Effect<readonly string[], FileSystemError>;
  /**
   * Real paths of the files below a directory, except in `node_modules` and hidden directories.
   * Empty when the directory cannot be read.
   */
  readonly listFiles: (directory: string) => Effect.Effect<readonly string[]>;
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
  /**
   * Real paths of the files the module and its imports were read from so far: modules it imports
   * later (an `import()` in `enable`) are listed once they are loaded. Empty once released.
   */
  readonly files: Effect.Effect<readonly string[]>;
  /**
   * Drops the module and its imports, and closes what their code opened (timers, servers,
   * sockets). Call it once the plugin it defines no longer runs. Idempotent.
   */
  readonly release: Effect.Effect<void>;
}

export interface ModuleImporterShape {
  /**
   * Imports a module by its absolute path, with fresh copies of its imports. `onUncaught` gets the
   * errors that the module's code throws or rejects outside of a call from the host. Interrupting
   * the import releases what it loaded.
   */
  readonly load: (path: string, onUncaught: (error: unknown) => void) => Effect.Effect<LoadedModule, ImportFailed>;
}

export class ModuleImporter extends Context.Service<ModuleImporter, ModuleImporterShape>()(
  "ntplatform/ModuleImporter"
) {}

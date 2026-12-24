/**
 * Ports of the plugin loader: the filesystem it reads packages from and the module system it
 * loads plugin code with. `bun.ts` implements them on Bun.
 *
 * @module
 */
import { Context, type Effect, type Option, type Scope } from "effect";
import type { FileSystemError, ImportFailed } from "./errors";

export interface PluginFilesShape {
  /** Real path of a file or directory (symbolic links resolved), or none when it does not exist. */
  readonly realPath: (path: string) => Effect.Effect<Option.Option<string>>;
  /** Names of the entries of a directory. */
  readonly readDirectory: (path: string) => Effect.Effect<readonly string[], FileSystemError>;
  /** Contents of a JSON file, parsed but not validated. */
  readonly readJson: (path: string) => Effect.Effect<unknown, FileSystemError>;
  /**
   * Calls `onChange` with the path, relative to `directory`, of every file or directory created,
   * changed or removed below it, until the scope closes.
   */
  readonly watch: (
    directory: string,
    onChange: (relativePath: string) => void
  ) => Effect.Effect<void, FileSystemError, Scope.Scope>;
}

export class PluginFiles extends Context.Service<PluginFiles, PluginFilesShape>()("ntplatform/PluginFiles") {}

export interface ModuleImporterShape {
  /** Imports a module by its absolute path and returns its namespace. */
  readonly load: (path: string) => Effect.Effect<unknown, ImportFailed>;
  /**
   * Drops from the module cache every module whose real path is below `root`, so that the next
   * `load` evaluates the code on disk again. Returns how many modules were dropped.
   */
  readonly evict: (root: string) => Effect.Effect<number>;
}

export class ModuleImporter extends Context.Service<ModuleImporter, ModuleImporterShape>()(
  "ntplatform/ModuleImporter"
) {}

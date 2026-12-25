/**
 * Why a plugin package could not be loaded. Every error names the package directory, so a report
 * can point at the package to fix.
 *
 * @module
 */
import { Data } from "effect";

/** The package has no usable `package.json`, or its `ntplatform` field is invalid. */
export class InvalidManifest extends Data.TaggedError("InvalidManifest")<{
  readonly path: string;
  readonly reason: string;
}> {
  override get message(): string {
    return `Invalid plugin package at "${this.path}": ${this.reason}`;
  }
}

/** The package is not on the allowlist. Its code was not run. */
export class NotAllowed extends Data.TaggedError("NotAllowed")<{ readonly id: string; readonly path: string }> {
  override get message(): string {
    return `Plugin "${this.id}" at "${this.path}" is not on the allowlist`;
  }
}

/** Importing the plugin module threw, or did not finish in time (`cause` is an `ImportTimeout`). */
export class ImportFailed extends Data.TaggedError("ImportFailed")<{
  readonly path: string;
  readonly cause: unknown;
  /** Files the import read before it failed, to know when a retry is worth it. */
  readonly files?: readonly string[];
  /**
   * A file the import looked for at a path that no longer exists: the runtime resolved the import
   * to a path it cached (a file since renamed), which a new load does not resolve again.
   */
  readonly missing?: string;
}> {
  override get message(): string {
    return `Cannot import the plugin module "${this.path}"`;
  }
}

/** The cause of an `ImportFailed` whose import did not finish within the loader's `loadTimeout`. */
export class ImportTimeout extends Data.TaggedError("ImportTimeout")<{ readonly milliseconds: number }> {
  override get message(): string {
    return `the import did not finish within ${this.milliseconds} ms`;
  }
}

/** The plugin module does not default-export the plugin its manifest declares. */
export class InvalidPluginExport extends Data.TaggedError("InvalidPluginExport")<{
  readonly path: string;
  readonly reason: string;
}> {
  override get message(): string {
    return `Invalid plugin module "${this.path}": ${this.reason}`;
  }
}

/** A filesystem operation failed. */
export class FileSystemError extends Data.TaggedError("FileSystemError")<{
  readonly path: string;
  readonly cause: unknown;
}> {
  override get message(): string {
    return `Filesystem operation failed on "${this.path}"`;
  }
}

export type LoadError = InvalidManifest | NotAllowed | ImportFailed | InvalidPluginExport;

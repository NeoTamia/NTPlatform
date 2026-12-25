/**
 * The loader's failures as the admin API shows them (`/api/v1/plugin-load-failures`).
 *
 * The loader keeps each failure with its error, whose cause may carry anything a module threw and
 * whose message names absolute paths. Neither leaves the host: the package is named by where it
 * was found, and the message is written here from the fields the loader logs anyway (its own
 * reasons, plugin ids, the class of an import's cause).
 *
 * @module
 */
import { isAbsolute, relative, resolve, sep } from "node:path";
import type {
  FailureReason,
  PluginLoadError,
  PluginLoadFailure,
  PluginLoadSource,
} from "@neotamia/ntplatform-contracts";
import { KNOWN_ERROR_NAMES, type ReplaceFailed } from "@neotamia/ntplatform-core";
import { ImportTimeout, type RecordedLoadFailure, type UpgradeError } from "@neotamia/ntplatform-core/discovery";
import { PluginNotReloadable, PluginReloadFailed } from "./app";

/** Where the loader looks for packages, as given to it, and what it installed. */
export interface LoadFailureSources {
  /** The plugins directory. */
  readonly directory?: string;
  /** The host's `package.json`, whose dependencies are plugins too. */
  readonly hostPackage?: string;
  /** Directories of the installed packages (`loader.packages`): their failures are `installed`. */
  readonly installed?: readonly string[];
}

/** Longest message served: a reason quoting a large manifest value stays readable. */
const MAX_MESSAGE_LENGTH = 500;

type LoaderError = RecordedLoadFailure["error"];

/**
 * The contract lists every tag the loader reports: a new error fails to compile here. Bracket
 * access: `bun lint` flags `._tag` even though the configuration allows `_tag`.
 */
const tagOf = (error: LoaderError): PluginLoadError => error["_tag"];

/** Describes the loader's failures, oldest first, without absolute paths or raw causes. */
export function describeLoadFailures(
  failures: readonly RecordedLoadFailure[],
  sources: LoadFailureSources = {}
): PluginLoadFailure[] {
  return failures
    .toSorted((left, right) => left.since.getTime() - right.since.getTime())
    .map(failure => describeLoadFailure(failure, sources));
}

export function describeLoadFailure(failure: RecordedLoadFailure, sources: LoadFailureSources = {}): PluginLoadFailure {
  const { source, name } = packageOf(failure.path, sources);
  const pluginId = pluginIdOf(failure.error);
  const path = resolve(failure.path);
  return {
    source,
    package: name,
    ...(pluginId === undefined ? {} : { pluginId }),
    error: tagOf(failure.error),
    installed: (sources.installed ?? []).some(installed => resolve(installed) === path),
    message: truncate(redactPaths(messageOf(failure.error), failure.path, sources)),
    since: failure.since.toISOString(),
  };
}

/**
 * What a failed reload answers (`POST /api/v1/plugins/:id/reload`): the loader's `upgrade` error,
 * described as `/api/v1/plugin-load-failures` would. `path` is the plugin's package directory.
 */
export function describeReloadFailure(
  error: UpgradeError,
  path: string,
  sources: LoadFailureSources = {}
): PluginNotReloadable | PluginReloadFailed {
  // The loader did not install it: the host's code registered it, or it was just uninstalled.
  if (error["_tag"] === "UnknownPlugin") return new PluginNotReloadable();
  const described = describeLoadFailure({ path, error, since: new Date(0) }, sources);
  return new PluginReloadFailed({ error: described.error, description: described.message });
}

function packageOf(path: string, { directory, hostPackage }: LoadFailureSources) {
  const absolute = resolve(path);
  if (directory !== undefined) {
    const inside = relative(resolve(directory), absolute);
    if (inside === "") return { source: "directory" as PluginLoadSource, name: "." };
    if (!inside.startsWith("..") && !isAbsolute(inside)) {
      return { source: "directory" as PluginLoadSource, name: inside.split(sep).join("/") };
    }
  }
  if (hostPackage !== undefined && absolute === resolve(hostPackage)) {
    return { source: "dependency" as PluginLoadSource, name: "package.json" };
  }
  // The last `node_modules` holds the package itself, even in a nested or isolated install.
  const marker = `${sep}node_modules${sep}`;
  const at = absolute.lastIndexOf(marker);
  if (at !== -1) {
    return {
      source: "dependency" as PluginLoadSource,
      name: absolute
        .slice(at + marker.length)
        .split(sep)
        .join("/"),
    };
  }
  return { source: "path" as PluginLoadSource, name: absolute.split(sep).at(-1) ?? "" };
}

function pluginIdOf(error: LoaderError): string | undefined {
  switch (error["_tag"]) {
    case "NotAllowed":
    case "DuplicatePlugin":
    case "InvalidPlugin":
    case "UnknownPlugin":
    case "ReplaceFailed":
      return error.id;
    case "ServiceConflict":
      return error.plugin;
    case "InvalidManifest":
    case "ImportFailed":
    case "InvalidPluginExport":
    case "FileSystemError":
      return undefined;
  }
}

/**
 * The loader's message without the paths it names. An import's cause shows by its class only, and
 * only when it is the language's or the runtime's: any other name is the module's own choice.
 */
function messageOf(error: LoaderError): string {
  switch (error["_tag"]) {
    case "InvalidManifest":
      return `Invalid plugin package: ${error.reason}`;
    case "NotAllowed":
      return `Plugin "${error.id}" is not on the allowlist: its code was not run`;
    case "ImportFailed": {
      const { cause } = error;
      if (cause instanceof ImportTimeout) return `Cannot import the plugin module: ${cause.message}`;
      const known = cause instanceof Error && KNOWN_ERROR_NAMES.has(cause.name);
      return `Cannot import the plugin module (${known ? cause.name : "it threw an error"})`;
    }
    case "InvalidPluginExport":
      return `Invalid plugin module: ${error.reason}`;
    case "FileSystemError":
      return "A directory or file of the package could not be read";
    case "ReplaceFailed":
      return replaceMessage(error);
    // Ids, service keys and the manager's own reasons.
    case "DuplicatePlugin":
    case "InvalidPlugin":
    case "ServiceConflict":
    case "UnknownPlugin":
      return error.message;
  }
}

/**
 * The outcome of an upgrade that did not start, from its fields. Not `error.message`, whose reason
 * is the manager's text: written for a log line, it may name what the new version waits for.
 */
function replaceMessage({ id, failure, errorType, current, restored }: ReplaceFailed): string {
  const outcome =
    current === "new"
      ? "the new version stays in place until its migrations finish"
      : restored
        ? "the previous version runs again"
        : "the previous version did not restart either";
  // Without a failure, the new version waited for services, or its start was cut short before it
  // ran (it stayed registered or disabled): the manager does not say which.
  const type = errorType === undefined ? "" : ` with ${errorType}`;
  const why = failure === undefined ? "" : ` (${reasonText(failure)}${type})`;
  return `The new version of "${id}" did not start${why}; ${outcome}`;
}

function reasonText(reason: FailureReason): string {
  switch (reason) {
    case "error":
      return "its enable failed";
    case "timeout":
      return "its enable timed out";
    case "interrupted":
      return "its start was interrupted";
    case "contract":
      return "it did not provide the services it declares";
    case "cycle":
      return "its services form a dependency cycle";
    case "migration":
      return "its migrations failed";
    case "locked":
      return "another host holds its migrations";
    case "pending":
      return "its migrations still run";
  }
}

/** A reason may quote a path of the package (a schema issue): it reads relative to the package. */
function redactPaths(message: string, path: string, { directory, hostPackage }: LoadFailureSources): string {
  const roots = [resolve(path), directory && resolve(directory), hostPackage && resolve(hostPackage, "..")]
    .filter((root): root is string => typeof root === "string" && root !== sep)
    // The longest first, so that a package path is not cut at its directory.
    .toSorted((left, right) => right.length - left.length);
  return roots.reduce((text, root) => text.split(root).join("."), message);
}

function truncate(message: string): string {
  return message.length <= MAX_MESSAGE_LENGTH ? message : `${message.slice(0, MAX_MESSAGE_LENGTH - 1)}…`;
}

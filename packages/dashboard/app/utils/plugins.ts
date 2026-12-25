// Helpers of the Plugins page around the admin API contract (`/api/v1/plugins`). Kept free of Nuxt
// globals so it can be unit tested on its own.
import {
  PluginLoadFailureListSchema,
  PluginStatusListSchema,
  PluginStatusSchema,
  type ApiVersion,
  type FailureReason,
  type PluginLoadError,
  type PluginFailure,
  type PluginLoadFailure,
  type PluginState,
  type PluginStatus,
} from "@neotamia/ntplatform-contracts";
import { Schema } from "effect";

export type {
  ApiVersion,
  FailureReason,
  PluginFailure,
  PluginLoadError,
  PluginLoadFailure,
  PluginState,
  PluginStatus,
} from "@neotamia/ntplatform-contracts";

export type PluginAction = "enable" | "disable";

/**
 * Runtime checks of an admin API answer. Eden types the response from the host's routes, but the
 * dashboard and the host are deployed apart: an older or newer host may answer another shape.
 */
export const isPluginStatus: (value: unknown) => value is PluginStatus = Schema.is(PluginStatusSchema);
export const isPluginStatusList: (value: unknown) => value is readonly PluginStatus[] =
  Schema.is(PluginStatusListSchema);
export const isPluginLoadFailureList: (value: unknown) => value is readonly PluginLoadFailure[] =
  Schema.is(PluginLoadFailureListSchema);

/**
 * What the Plugins page says about a failure: the label of its reason, then the host's message
 * (the members of a cycle, the services not provided, a timeout's duration). For `error` and
 * `migration`, a host from before `hostMessage` put the text of what the plugin threw in the
 * message, which may carry a secret: without the marker, only the label is shown.
 */
export function failureText({ reason, message, hostMessage }: PluginFailure): string {
  const label = failureLabel(reason);
  const fromPlugin = reason === "error" || reason === "migration";
  if ((fromPlugin && hostMessage !== true) || message === "") return label;
  return `${label}: ${message}`;
}

/** Short label for a failure reason. */
export function failureLabel(reason: FailureReason): string {
  switch (reason) {
    case "error":
      return "Startup error";
    case "timeout":
      return "Startup timed out";
    case "interrupted":
      return "Startup interrupted";
    case "contract":
      return "Missing provided services";
    case "cycle":
      return "Dependency cycle";
    case "migration":
      return "Migration failed";
    case "locked":
      return "Another host is migrating it";
    case "pending":
      return "Migration still running";
  }
}

/** Short label for why a package was not loaded; the failure message gives the detail. */
export function loadErrorLabel(error: PluginLoadError): string {
  switch (error) {
    case "InvalidManifest":
      return "Invalid manifest";
    case "NotAllowed":
      return "Not on the allowlist";
    case "ImportFailed":
      return "Import failed";
    case "InvalidPluginExport":
      return "Invalid plugin export";
    case "DuplicatePlugin":
      return "Duplicate plugin id";
    case "InvalidPlugin":
      return "Invalid plugin";
    case "ServiceConflict":
      return "Service conflict";
    case "UnknownPlugin":
      return "Unknown plugin";
    case "ReplaceFailed":
      return "Upgrade failed";
    case "FileSystemError":
      return "Unreadable files";
  }
}

/**
 * Failures the host retries on its own, like the core's (`retryFailedPlugins`, which the dashboard
 * assumes the host runs): not an error to fix. The dashboard polls while a plugin is in one, to show the outcome;
 * the admin may enable the plugin now or disable it.
 */
export function isRetryableFailure(reason: FailureReason): boolean {
  return reason === "interrupted" || reason === "locked" || reason === "pending";
}

/** Statuses that change without an action: the dashboard polls while a plugin is in one. */
export function isPluginTransient({ state, failure }: PluginStatus): boolean {
  if (state === "failed") return failure !== undefined && isRetryableFailure(failure.reason);
  return state === "enabling" || state === "migrating" || state === "waiting";
}

/**
 * Actions the Plugins page offers. A failure the host retries on its own offers both: retry now,
 * or stop it from being retried.
 */
export function pluginActionsFor({ state, failure }: PluginStatus): readonly PluginAction[] {
  if (state === "failed" && failure !== undefined && isRetryableFailure(failure.reason)) return ["enable", "disable"];
  return [pluginActionFor(state)];
}

/** Plugin id of a dashboard path under /plugins/<id>, or undefined for the core pages. */
export function pluginIdOfPath(path: string): string | undefined {
  return /^\/plugins\/([^/]+)/.exec(path)?.[1];
}

/** True while the host is bringing the plugin up: no action can be taken on it. */
export function isPluginBusy(state: PluginState): boolean {
  return state === "enabling" || state === "migrating";
}

/**
 * The action a toggle performs for a plugin in this state. A `waiting` plugin is already wanted:
 * it starts by itself when its services arrive, so the only action left is to disable it.
 */
export function pluginActionFor(state: PluginState): PluginAction {
  return state === "enabled" || state === "waiting" || isPluginBusy(state) ? "disable" : "enable";
}

/** What the dashboard shows before the API answers: the state an action is heading to. */
export function optimisticStatus(plugin: PluginStatus, action: PluginAction): PluginStatus {
  return { id: plugin.id, name: plugin.name, state: action === "enable" ? "enabling" : "disabled" };
}

/** How the Plugins page shows a mounted API version. */
export interface ApiVersionView {
  /** `v<N>`, the path segment clients call. */
  readonly label: string;
  /**
   * `scheduled`: deprecated from a later date, still live. `sunset`: past its sunset date, the
   * host answers 410 Gone on it.
   */
  readonly status: "live" | "scheduled" | "deprecated" | "sunset";
  /** The label, with the deprecation and its dates. */
  readonly text: string;
  /** Where clients learn about the deprecation or the sunset: an http(s) URL only. */
  readonly href?: string;
}

// Deprecation and sunset are instants (HTTP header dates): their UTC day is the one clients see.
const day = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

/** Time of an ISO 8601 date, or `NaN` when it is missing or not a date. */
const timeOf = (value: string | undefined): number => (value === undefined ? Number.NaN : Date.parse(value));

/** A plugin sets the links: never render one that could run script (`javascript:`) or is relative. */
function safeLink(value: string | undefined): string | undefined {
  if (value === undefined || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
}

/** Describes a version the plugin mounted, at `now`: live, deprecated (now or later), or past its sunset. */
export function describeApiVersion({ version, deprecated }: ApiVersion, now: Date): ApiVersionView {
  const label = `v${version}`;
  if (deprecated === undefined) return { label, status: "live", text: label };
  const since = timeOf(deprecated.since);
  const sunset = timeOf(deprecated.sunset);
  const link = safeLink(deprecated.link);
  const sunsetLink = safeLink(deprecated.sunsetLink);
  const withHref = (view: Omit<ApiVersionView, "href">, href: string | undefined): ApiVersionView =>
    href === undefined ? view : { ...view, href };
  if (sunset <= now.getTime()) {
    return withHref(
      { label, status: "sunset", text: `${label} past its sunset (${day.format(sunset)})` },
      sunsetLink ?? link
    );
  }
  const until = Number.isNaN(sunset) ? "" : `, sunset ${day.format(sunset)}`;
  if (since > now.getTime()) {
    return withHref(
      { label, status: "scheduled", text: `${label} deprecated from ${day.format(since)}${until}` },
      link ?? sunsetLink
    );
  }
  return withHref({ label, status: "deprecated", text: `${label} deprecated${until}` }, link ?? sunsetLink);
}

/** Window title: the page's title then the product's, or the product's alone. */
export function windowTitle(pageTitle: string | undefined, appTitle: string): string {
  return pageTitle === undefined || pageTitle === "" || pageTitle === appTitle
    ? appTitle
    : `${pageTitle} - ${appTitle}`;
}

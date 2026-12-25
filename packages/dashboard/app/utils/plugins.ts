// Helpers of the Plugins page around the admin API contract (`/api/v1/plugins`). Kept free of Nuxt
// globals so it can be unit tested on its own.
import {
  PluginStatusListSchema,
  PluginStatusSchema,
  type ApiVersion,
  type FailureReason,
  type PluginState,
  type PluginStatus,
} from "@neotamia/ntplatform-contracts";
import { Schema } from "effect";

export type {
  ApiVersion,
  FailureReason,
  PluginFailure,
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

/** Short label for a failure reason; the failure message gives the detail. */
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

/**
 * Failures the host retries at its next start (`enableAll`), like the core's: not an error to fix.
 * Nothing retries them sooner, so the dashboard does not poll for them; the admin may enable the
 * plugin now or disable it.
 */
export function isRetryableFailure(reason: FailureReason): boolean {
  return reason === "interrupted" || reason === "locked" || reason === "pending";
}

/** Statuses that change without an action: the dashboard polls while a plugin is in one. */
export function isPluginTransient({ state }: PluginStatus): boolean {
  return state === "enabling" || state === "migrating" || state === "waiting";
}

/**
 * Actions the Plugins page offers. A failure the host retries at its next start offers both: retry
 * now, or stop it from being retried.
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
  /** `sunset`: past its sunset date, the host answers 410 Gone on it. */
  readonly status: "live" | "deprecated" | "sunset";
  /** The label, with the deprecation and the sunset date when there is one. */
  readonly text: string;
}

// Sunset is an instant (an HTTP-date in the `Sunset` header): its UTC day is the one clients see.
const sunsetDate = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

/** Describes a version the plugin mounted, at `now`: live, deprecated, or past its sunset. */
export function describeApiVersion({ version, deprecated }: ApiVersion, now: Date): ApiVersionView {
  const label = `v${version}`;
  if (deprecated === undefined) return { label, status: "live", text: label };
  const sunset = deprecated.sunset === undefined ? Number.NaN : Date.parse(deprecated.sunset);
  if (Number.isNaN(sunset)) return { label, status: "deprecated", text: `${label} deprecated` };
  const day = sunsetDate.format(sunset);
  return sunset <= now.getTime()
    ? { label, status: "sunset", text: `${label} past its sunset (${day})` }
    : { label, status: "deprecated", text: `${label} deprecated, sunset ${day}` };
}

/** Window title: the page's title then the product's, or the product's alone. */
export function windowTitle(pageTitle: string | undefined, appTitle: string): string {
  return pageTitle === undefined || pageTitle === "" || pageTitle === appTitle
    ? appTitle
    : `${pageTitle} - ${appTitle}`;
}

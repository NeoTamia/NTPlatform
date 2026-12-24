// Admin API contract for plugins (`/api/v1/plugins`). Kept free of Nuxt globals so it can be
// unit tested on its own.

/** `migrating` arrives with the plugin database work; the dashboard already shows it. */
export const pluginStates = [
  "registered",
  "enabling",
  "migrating",
  "enabled",
  "waiting",
  "disabled",
  "failed",
] as const;

export type PluginState = (typeof pluginStates)[number];

/** Why a plugin is `failed`. */
export const failureReasons = [
  "error",
  "timeout",
  "interrupted",
  "contract",
  "cycle",
  "migration",
  "locked",
  "pending",
] as const;

export type FailureReason = (typeof failureReasons)[number];

export interface PluginFailure {
  readonly reason: FailureReason;
  readonly message: string;
}

export interface PluginStatus {
  readonly id: string;
  readonly name: string;
  readonly state: PluginState;
  /** Set when the plugin is `failed`. */
  readonly failure?: PluginFailure;
  /** Set when the plugin is `waiting`: the required services that are not available yet. */
  readonly waitingFor?: readonly string[];
  /** Set when a `waiting` plugin was running until this provider was disabled or unregistered. */
  readonly suspendedBy?: string;
}

export type PluginAction = "enable" | "disable";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const isOneOf = <const T extends string>(values: readonly T[], value: unknown): value is T =>
  values.some(candidate => candidate === value);

const isFailure = (value: unknown): value is PluginFailure =>
  isRecord(value) && isOneOf(failureReasons, value.reason) && typeof value.message === "string";

const isStringList = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every(entry => typeof entry === "string");

export function isPluginStatus(value: unknown): value is PluginStatus {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    isOneOf(pluginStates, value.state) &&
    (value.failure === undefined || isFailure(value.failure)) &&
    (value.waitingFor === undefined || isStringList(value.waitingFor)) &&
    (value.suspendedBy === undefined || typeof value.suspendedBy === "string")
  );
}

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

/** Window title: the page's title then the product's, or the product's alone. */
export function windowTitle(pageTitle: string | undefined, appTitle: string): string {
  return pageTitle === undefined || pageTitle === "" || pageTitle === appTitle
    ? appTitle
    : `${pageTitle} - ${appTitle}`;
}

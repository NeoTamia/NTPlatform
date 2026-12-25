/**
 * The host's HTTP layer: the Elysia app (health, admin API, plugin gate, CORS), the host side of
 * the `Http` service and the authorization port. Plugins import `@neotamia/ntplatform-sdk/http`.
 *
 * @module
 */
export { Forbidden, RequestAbilities, authorize, mayActOnAnyPlugin, type RequestAbilitiesShape } from "./abilities";
export {
  ApiVersionSunset,
  PluginDisabled,
  PluginFailed,
  PluginStarting,
  PluginWaiting,
  UnknownApiVersion,
  createHttpApp,
  type HttpApp,
  type HttpAppOptions,
} from "./app";
export { describeLoadFailure, describeLoadFailures, type LoadFailureSources } from "./load-failures";
export { log, type Log, type LogFields } from "./logger";
export {
  MountClosed,
  defaultCredentialHeaders,
  makePluginRoutes,
  type MountedVersion,
  type PluginRoutes,
  type PluginRoutesOptions,
} from "./routes";

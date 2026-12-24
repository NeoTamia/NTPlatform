/**
 * What a plugin imports to serve HTTP: the {@link Http} mount point, the Effect runner that turns
 * typed failures into RFC 9457 problems, and the wrapper that makes Effect schemas usable by Elysia.
 *
 * @module
 */
export { standard } from "@neotamia/ntplatform-contracts";
export {
  makeRunner,
  problemNames,
  problemOf,
  requestIdOf,
  type ErrorResponses,
  type InternalErrorResponse,
  type ProblemCode,
  type ProblemExtension,
  type ProblemResponse,
  type ProblemType,
  type RouteContext,
  type RunnerOptions,
  type StatusMap,
} from "./effect-http";
export { frameworkProblem, problemErrors, type ProblemErrorsOptions } from "./errors";
export {
  Http,
  VersionAlreadyMounted,
  type Deprecation,
  type Handler,
  type HttpShape,
  type MountOptions,
} from "./routes";

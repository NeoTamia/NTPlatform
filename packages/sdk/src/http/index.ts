/**
 * What a plugin imports to serve HTTP: the {@link Http} mount point, the Effect runner that turns
 * typed failures into RFC 9457 problems, `problemErrors` for Elysia's own errors, and the wrapper
 * that makes Effect schemas usable by Elysia.
 *
 * Requires `elysia` and `@casl/ability` (the request context carries a CASL ability). Both are
 * optional peer dependencies of the SDK: install them in a plugin that imports this entry point.
 *
 * @module
 */
export { standard } from "../schema";
export { frameworkProblem, problemErrors, type ProblemErrorsOptions } from "./errors";
export { problemNames, type ProblemCode, type ProblemNames, type ProblemType } from "./names";
export {
  makeRunner,
  problemOf,
  requestIdOf,
  type ErrorResponses,
  type InternalErrorResponse,
  type ProblemExtension,
  type ProblemResponse,
  type ProblemSpec,
  type ProblemTable,
  type ReservedTag,
  type RouteContext,
  type RunnerOptions,
} from "./runner";
export {
  Http,
  InvalidDeprecation,
  VersionAlreadyMounted,
  type Deprecation,
  type Handler,
  type HttpShape,
  type MountOptions,
  type Principal,
  type RequestContext,
} from "./service";

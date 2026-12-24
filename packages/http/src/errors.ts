/**
 * RFC 9457 answers for the errors Elysia raises itself: validation, unparsable bodies, unknown
 * routes, and anything a handler throws. Elysia's own answers echo the request (`found`) or the
 * error message; these keep both server-side.
 *
 * @module
 */
import { Elysia, NotFound, ParseError, ValidationError, problem } from "elysia";
import { problemNames, problemOf, requestIdOf } from "./effect-http";

export interface ProblemErrorsOptions {
  /** Called with an error Elysia did not raise itself, before the generic 500 answers it. */
  readonly onUnexpected?: (error: unknown, requestId: string | undefined) => void;
}

/** Problem of an error Elysia raised, or `undefined` when the error is unexpected. */
export function frameworkProblem(error: unknown, requestId: string | undefined) {
  // Response validation failures (status 500) are server bugs and fall through to the generic error.
  if (error instanceof ValidationError && error.status === 422) {
    // Keep where validation failed; Elysia's other diagnostics echo the request and stay out.
    const { payload } = error;
    const location = "property" in payload ? { on: payload.on, property: payload.property } : {};
    return problem(422, { ...problemNames("ValidationError"), requestId, ...location });
  }
  if (error instanceof ParseError) return problemOf(400, "ParseError", requestId);
  if (error instanceof NotFound) return problemOf(404, "NotFound", requestId);
  return undefined;
}

/**
 * Elysia plugin that answers every error of the app it is used in with a problem document. Use it
 * first, so that it covers every route: `new Elysia().use(problemErrors()).get(...)`.
 */
export const problemErrors = (options: ProblemErrorsOptions = {}) =>
  new Elysia({ name: "ntplatform/problem-errors" }).onError("global", ({ error, request, set }) => {
    const requestId = requestIdOf({ request, set });
    const known = frameworkProblem(error, requestId);
    if (known) return known;
    options.onUnexpected?.(error, requestId);
    return problemOf(500, "InternalError", requestId);
  });

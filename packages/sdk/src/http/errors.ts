/**
 * RFC 9457 answers for the errors Elysia raises itself: validation, unparsable bodies, unknown
 * routes, and anything a handler throws. Elysia's own answers echo the request (`found`) or the
 * error message; these keep both server-side.
 *
 * @module
 */
import { Elysia, ElysiaStatus, NotFound, ParseError, ValidationError, problem } from "elysia";
import { problemNames } from "./names";
import { problemOf, requestIdOf } from "./runner";

export interface ProblemErrorsOptions {
  /** Called with an error Elysia did not raise itself, before the generic 500 answers it. */
  readonly onUnexpected?: (error: unknown, requestId: string | undefined) => void;
}

/** Problem of an error Elysia raised, or `undefined` for any other error. */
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
    // A thrown `status(...)` or `problem(...)` is an answer, not a failure: Elysia sends it.
    if (error instanceof ElysiaStatus) return undefined;
    const requestId = requestIdOf({ request, set });
    const answer = frameworkProblem(error, requestId);
    if (!answer) options.onUnexpected?.(error, requestId);
    // A `Response`, not the problem itself: Elysia would add the hook's return type to every
    // route's responses, and Eden would lose the routes' own types.
    return toResponse(answer ?? problemOf(500, "InternalError", requestId));
  });

function toResponse({ status, response }: { readonly status: number; readonly response: unknown }): Response {
  return new Response(JSON.stringify(response), {
    status,
    headers: { "content-type": "application/problem+json" },
  });
}

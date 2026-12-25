// RFC 9457 problem documents returned by the NTPlatform API. Kept free of Nuxt globals so it can be
// unit tested on its own.

export interface ProblemDocument {
  /** Kebab-case slug of `code`, or `about:blank` when the response was not a problem document. */
  readonly type: string;
  /** Stable SCREAMING_SNAKE_CASE code that clients dispatch on. */
  readonly code: string;
  readonly title: string;
  /** HTTP status, or 0 when no response arrived. */
  readonly status: number;
  /** Facts about this occurrence. */
  readonly detail?: string;
  readonly requestId?: string;
}

/** Error thrown by the API clients, carrying the problem document to show the user. */
export class ApiProblem extends Error {
  readonly problem: ProblemDocument;

  constructor(problem: ProblemDocument) {
    super(problem.detail ?? problem.title);
    this.name = "ApiProblem";
    this.problem = problem;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const optionalString = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

const KEBAB_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Reads a response body as a problem document, with a generic one when it is not. A problem
 * without the `code` extension (from a proxy or another service) keeps its title and detail.
 */
export function parseProblem(body: unknown, status: number): ProblemDocument {
  if (isRecord(body) && typeof body.title === "string") {
    const type = optionalString(body.type);
    const code =
      optionalString(body.code) ??
      (type !== undefined && KEBAB_SLUG.test(type) ? type.toUpperCase().replaceAll("-", "_") : "HTTP_ERROR");
    const detail = optionalString(body.detail);
    const requestId = optionalString(body.requestId);
    return {
      type: type ?? code.toLowerCase().replaceAll("_", "-"),
      code,
      title: body.title,
      status: typeof body.status === "number" ? body.status : status,
      ...(detail === undefined ? {} : { detail }),
      ...(requestId === undefined ? {} : { requestId }),
    };
  }
  if (status === 0) return { type: "about:blank", code: "NETWORK_ERROR", title: "The API is unreachable", status };
  return { type: "about:blank", code: "HTTP_ERROR", title: `The API answered with status ${status}`, status };
}

/** Text under a problem's title in a toast or an alert: the detail, then the request id to report. */
export function describeProblem({ detail, requestId }: ProblemDocument): string | undefined {
  const parts = [detail, requestId === undefined ? undefined : `Request ID: ${requestId}`];
  const text = parts.filter(part => part !== undefined).join(" · ");
  return text === "" ? undefined : text;
}

/** Problem document for a response that does not match the contract. */
export function invalidResponseProblem(status: number): ProblemDocument {
  return { type: "about:blank", code: "INVALID_RESPONSE", title: "The API returned an unexpected response", status };
}

/**
 * Problem document of a request that failed: the response's problem document, or a generic one.
 * Eden reports a request that got no response (network error, timeout) without a `response`.
 */
export function failedRequestProblem({
  error,
  status,
  response,
}: {
  readonly error: unknown;
  readonly status: number;
  readonly response: Response | undefined;
}): ProblemDocument {
  if (response === undefined) return parseProblem(undefined, 0);
  return parseProblem(isRecord(error) ? error.value : undefined, status);
}

/** Turns anything a request can throw into a problem document: an `ApiProblem`, or anything else. */
export function toProblem(error: unknown): ProblemDocument {
  if (error instanceof ApiProblem) return error.problem;
  return parseProblem(undefined, 0);
}

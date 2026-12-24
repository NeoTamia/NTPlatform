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

/** Reads a response body as a problem document, with a generic one when it is not. */
export function parseProblem(body: unknown, status: number): ProblemDocument {
  if (isRecord(body) && typeof body.code === "string" && typeof body.title === "string") {
    const detail = optionalString(body.detail);
    const requestId = optionalString(body.requestId);
    return {
      type: optionalString(body.type) ?? body.code.toLowerCase().replaceAll("_", "-"),
      code: body.code,
      title: body.title,
      status: typeof body.status === "number" ? body.status : status,
      ...(detail === undefined ? {} : { detail }),
      ...(requestId === undefined ? {} : { requestId }),
    };
  }
  if (status === 0) return { type: "about:blank", code: "NETWORK_ERROR", title: "The API is unreachable", status };
  return { type: "about:blank", code: "HTTP_ERROR", title: `The API answered with status ${status}`, status };
}

/** Problem document for a response that does not match the contract. */
export function invalidResponseProblem(status: number): ProblemDocument {
  return { type: "about:blank", code: "INVALID_RESPONSE", title: "The API returned an unexpected response", status };
}

/**
 * Turns anything a request can throw into a problem document: an `ApiProblem`, an ofetch
 * `FetchError` (matched by shape, so this module does not depend on ofetch), or anything else.
 */
export function toProblem(error: unknown): ProblemDocument {
  if (error instanceof ApiProblem) return error.problem;
  if (isRecord(error) && "data" in error) {
    const status = typeof error.status === "number" ? error.status : 0;
    return parseProblem(error.data, status);
  }
  return parseProblem(undefined, 0);
}

/**
 * What the backend checks on each request before trusting its cookies, and how Better Auth's own
 * error answers become RFC 9457 problem documents.
 *
 * @module
 */

/** An allowed origin, as the host's `CORS_ORIGINS` gives them: exact, or a pattern. */
export type OriginMatcher = string | RegExp;

/** Methods that change nothing (RFC 9110, section 9.2.1): a cross-site request with them is harmless. */
const safeMethods: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

export const isAllowedOrigin = (origin: string, allowed: readonly OriginMatcher[]): boolean =>
  allowed.some(matcher => (typeof matcher === "string" ? matcher === origin : matcher.test(origin)));

/**
 * The origin a browser says the request comes from: its `Origin`, or without one its `Referer`'s
 * origin. `Origin: null` (a sandboxed frame, a `data:` page, some redirects) names no origin, and
 * no `Referer` can stand in for it.
 */
export function requestOrigin(request: Request): string | undefined {
  const origin = request.headers.get("origin");
  if (origin !== null) return origin === "null" ? undefined : origin;
  const referer = URL.parse(request.headers.get("referer") ?? "");
  return referer?.origin === undefined || referer.origin === "null" ? undefined : referer.origin;
}

/**
 * Whether the session cookie of this request may be trusted. Browsers send cookies with requests
 * that other sites start (a form posted from another subdomain of the same site, for which
 * `SameSite=Lax` is no barrier), and a simple POST needs no CORS preflight: a request that may
 * change something must come from an origin the host trusts, said by `Origin` (or `Referer`).
 * Without either, it is refused: every browser sends `Origin` with a POST.
 */
export function cookiesUsable(request: Request, trusted: readonly OriginMatcher[]): boolean {
  if (safeMethods.has(request.method)) return true;
  const origin = requestOrigin(request);
  return origin !== undefined && isAllowedOrigin(origin, trusted);
}

const errorCode = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;

/** `INVALID_EMAIL_OR_PASSWORD` → "Invalid email or password": one title per code. */
const titleOf = (code: string): string => {
  const words = code.toLowerCase().replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/**
 * Better Auth's answer, with an error turned into a problem document. Better Auth answers errors
 * with `{ code, message }`: the code stays (`code`, its slug as `type`), the message does not (a
 * validation message echoes the request). A server error says nothing but `INTERNAL_ERROR`.
 */
export async function withProblemErrors(response: Response, requestId: string | undefined): Promise<Response> {
  if (response.status < 400) return response;
  const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (type === "application/problem+json") return response;
  let body: unknown;
  try {
    body = type === "application/json" ? await response.clone().json() : undefined;
  } catch {
    body = undefined;
  }
  const given = typeof body === "object" && body !== null ? (body as Record<string, unknown>).code : undefined;
  const code =
    response.status >= 500
      ? "INTERNAL_ERROR"
      : typeof given === "string" && errorCode.test(given)
        ? given
        : response.status === 429
          ? "TOO_MANY_REQUESTS"
          : response.status === 404
            ? "NOT_FOUND"
            : "HTTP_ERROR";
  const headers = new Headers(response.headers);
  for (const name of ["content-length", "content-encoding", "transfer-encoding"]) headers.delete(name);
  return problemResponse(response.status, code, requestId, headers);
}

/** A problem document with a stable code, its slug as `type` and one title per code. */
export function problemResponse(
  status: number,
  code: string,
  requestId: string | undefined,
  headers: Headers = new Headers()
): Response {
  headers.set("content-type", "application/problem+json");
  const problem = {
    type: code.toLowerCase().replaceAll("_", "-"),
    code,
    title: code === "INTERNAL_ERROR" ? "Internal server error" : titleOf(code),
    status,
    requestId,
  };
  return new Response(JSON.stringify(problem), { status, headers });
}

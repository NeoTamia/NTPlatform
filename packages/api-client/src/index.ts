/**
 * Typed Eden client of the host's own routes: `/health`, `/ready` and the admin API under
 * `/api/v1/plugins`. Plugin routes (`/api/plugins/<id>/v<N>`) come and go with the plugins, so
 * they are not part of the type.
 *
 * The type comes from `@neotamia/ntplatform-http`, the reusable host layer, so every host built on
 * it shares this client. Eden lives here rather than in each consumer: Elysia has an optional
 * peer dependency on TypeScript, so a consumer that also declares the Vue compiler's TypeScript 6
 * would install a second Elysia whose types no longer match the host's.
 *
 * The public types are built from `elysia` and `@neotamia/ntplatform-http`, hence peer
 * dependencies. In this monorepo they resolve through this package's devDependencies, against
 * TypeScript 7: a consumer such as the dashboard does not declare them.
 *
 * @module
 */
import { treaty } from "@elysia/eden";
import type { HttpApp } from "@neotamia/ntplatform-http";

export type { HttpApp };
export type HostClient = ReturnType<typeof treaty<HttpApp>>;

export interface HostClientOptions {
  /** Sent with every request. */
  readonly headers?: Readonly<Record<string, string>>;
  /** A request that gets no answer within this delay is aborted. */
  readonly timeoutMs?: number;
  /**
   * Whether the browser sends cookies: `include` for a host with cookie sessions on another
   * origin. Defaults to the browser's `same-origin`.
   */
  readonly credentials?: RequestCredentials;
}

/** Statuses whose response has no body: building one with even an empty body throws in browsers. */
const nullBodyStatuses: ReadonlySet<number> = new Set([101, 103, 204, 205, 304]);

/** Content types Eden parses with a strict `JSON.parse`, which rejects the whole call on bad JSON. */
const jsonTypes: ReadonlySet<string> = new Set(["application/json", "application/problem+json"]);

/**
 * `fetch`, with a timeout, and with a JSON answer whose body does not parse (a proxy's HTML page
 * labelled JSON, an empty 200) handed to Eden as text: Eden would otherwise reject the call as if
 * no response had arrived, and the caller would lose the real status.
 */
const hostFetch = (timeoutMs: number | undefined, credentials: RequestCredentials | undefined) =>
  async function fetchHost(input: string | Request | URL, init?: RequestInit): Promise<Response> {
    // A signal per request: one created with the client would expire for every later request.
    const timeout = timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs);
    const signal = timeout && init?.signal ? AbortSignal.any([init.signal, timeout]) : (timeout ?? init?.signal);
    const response = await fetch(input, {
      ...init,
      ...(signal ? { signal } : {}),
      ...(credentials ? { credentials } : {}),
    });
    const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (type === undefined || !jsonTypes.has(type)) return response;
    // A copy is read, so that a valid answer reaches Eden untouched (`url`, `redirected`, `type`).
    const body = await response.clone().text();
    if (isJson(body)) return response;
    const headers = new Headers(response.headers);
    // The body is decoded text now: its length and encoding headers no longer describe it.
    for (const name of ["content-length", "content-encoding", "transfer-encoding"]) headers.delete(name);
    headers.set("content-type", "text/plain");
    const { status, statusText } = response;
    return new Response(nullBodyStatuses.has(status) ? null : body, { status, statusText, headers });
  };

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Client of the host at `baseURL`, an absolute URL. Eden never retries, and it answers a request
 * that got no response (network error, timeout) with an error whose `response` is undefined.
 */
export function createHostClient(baseURL: string, options: HostClientOptions = {}): HostClient {
  const { headers, timeoutMs, credentials } = options;
  return treaty<HttpApp>(baseURL, {
    // The contracts carry dates as ISO 8601 strings: Eden must not turn them into `Date`s.
    parseDate: false,
    ...(headers ? { headers: { ...headers } } : {}),
    // Eden declares Bun's `typeof fetch`, whose `preconnect` it never calls.
    fetcher: Object.assign(hostFetch(timeoutMs, credentials), { preconnect: fetch.preconnect }),
  });
}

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
}

/** `fetch`, with a timeout. */
const hostFetch = (timeoutMs: number | undefined) =>
  async function fetchHost(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    // A signal per request: one created with the client would expire for every later request.
    const timeout = timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs);
    const signal = timeout && init?.signal ? AbortSignal.any([init.signal, timeout]) : (timeout ?? init?.signal);
    return fetch(input, { ...init, ...(signal ? { signal } : {}) });
  };

/**
 * Client of the host at `baseURL`, an absolute URL. Eden never retries, and it answers a request
 * that got no response (network error, timeout) with an error whose `response` is undefined.
 */
export function createHostClient(baseURL: string, options: HostClientOptions = {}): HostClient {
  const { headers, timeoutMs } = options;
  return treaty<HttpApp>(baseURL, {
    // The contracts carry dates as ISO 8601 strings: Eden must not turn them into `Date`s.
    parseDate: false,
    ...(headers ? { headers: { ...headers } } : {}),
    // Eden declares Bun's `typeof fetch`, whose `preconnect` it never calls.
    fetcher: Object.assign(hostFetch(timeoutMs), { preconnect: fetch.preconnect }),
  });
}

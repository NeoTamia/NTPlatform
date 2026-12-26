import { isSessionAnswer, type SessionPrincipal, type SessionRule } from "../utils/session";

export interface AuthSession {
  /** The signed-in person, or null. Known once `ensureLoaded` resolved. */
  readonly principal: Readonly<ReturnType<typeof useState<SessionPrincipal | null>>>;
  /** Asks the API who is signed in and what they may do; resolves with their rules. */
  ensureLoaded(): Promise<SessionRule[]>;
  /** Signs in, then reloads the dashboard on `redirect`. Throws an `ApiProblem` when refused. */
  signIn(email: string, password: string, redirect: string): Promise<void>;
  /** Signs out, then reloads the dashboard on the sign-in page. */
  signOut(): Promise<void>;
}

/** The problem document of a refused request, as an `ApiProblem`. */
async function problemOf(response: Response): Promise<ApiProblem> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  return new ApiProblem(parseProblem(body, response.status));
}

// The in-flight first lookup, shared by the ability source and the route middleware.
let lookup: Promise<SessionRule[]> | undefined;

/**
 * The Better Auth session, from the dashboard's side. Every call sends the session cookie to the
 * API (`credentials: "include"`): the API is usually on another origin of the same site. A sign-in
 * or a sign-out reloads the dashboard, so that nothing loaded for the previous user stays around.
 */
export function useAuthSession(): AuthSession {
  const config = useRuntimeConfig().public;
  const base = absoluteBaseURL(config.apiBaseUrl, useRequestURL().origin);
  const principal = useState<SessionPrincipal | null>("ntplatform:auth:principal", () => null);

  const call = (path: string, init: RequestInit = {}) =>
    fetch(`${base}${path}`, {
      ...init,
      credentials: "include",
      headers: { accept: "application/json, application/problem+json", ...init.headers },
      signal: AbortSignal.timeout(10_000),
    });

  const load = async () => {
    // Better Auth pushes the session's expiry back here, with a new cookie; the platform API
    // never does. A failure only means no refresh: `/api/v1/me` decides.
    await call("/api/auth/get-session").catch(() => undefined);
    const response = await call("/api/v1/me");
    if (!response.ok) throw await problemOf(response);
    const body: unknown = await response.json();
    if (!isSessionAnswer(body)) throw new ApiProblem(invalidResponseProblem(response.status));
    principal.value = body.principal;
    return body.rules;
  };

  return {
    principal,
    ensureLoaded: () =>
      (lookup ??= load().catch(error => {
        lookup = undefined;
        principal.value = null;
        throw error;
      })),
    async signIn(email, password, redirect) {
      let response: Response;
      try {
        response = await call("/api/auth/sign-in/email", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email, password, rememberMe: true }),
        });
      } catch (error) {
        throw new ApiProblem(toProblem(error));
      }
      if (!response.ok) throw await problemOf(response);
      await reloadNuxtApp({ path: redirect, force: true });
    },
    async signOut() {
      // Signed out in the dashboard even if the API is unreachable: the cookie then expires on its own.
      await call("/api/auth/sign-out", { method: "POST" }).catch(() => undefined);
      principal.value = null;
      await reloadNuxtApp({ path: "/login", force: true });
    },
  };
}

/**
 * Loads the Better Auth glue, and with it the backend's package. The package is optional: an image
 * built without it (the default, `AUTH_BACKENDS=token`) does not contain it, so choosing it there is
 * a configuration error, said once instead of a resolution stack trace.
 *
 * @module
 */

/** `AUTH_BACKEND=better-auth`, but the host was installed without its package. */
export class AuthBackendMissing extends Error {
  constructor() {
    super("AUTH_BACKEND=better-auth, but @neotamia/ntplatform-auth-better-auth is not installed");
    this.name = "AuthBackendMissing";
  }
}

const PACKAGE = "@neotamia/ntplatform-auth-better-auth";

/** Whether `error` is Bun's failure to resolve the backend's package (or one of its entry points). */
export function isMissingPackage(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, specifier } = error as { readonly code?: unknown; readonly specifier?: unknown };
  return (
    code === "ERR_MODULE_NOT_FOUND" &&
    typeof specifier === "string" &&
    (specifier === PACKAGE || specifier.startsWith(`${PACKAGE}/`))
  );
}

/**
 * Runs a dynamic import of the backend's code.
 *
 * @throws AuthBackendMissing when it cannot resolve the backend's package.
 */
export async function importBackend<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (isMissingPackage(error)) throw new AuthBackendMissing();
    throw error;
  }
}

/** The glue module, imported only when chosen: a host that does not choose it never resolves it. */
export const loadBetterAuth = () => importBackend(() => import("./better-auth"));

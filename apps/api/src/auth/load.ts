/**
 * Loads the Better Auth glue, and with it the backend's package. The package is optional: an image
 * built without it (the default, `AUTH_BACKENDS=token`) does not contain it, so choosing it there is
 * a configuration error, said once (`auth.backend.not_installed`) instead of a resolution stack
 * trace. The build leaves the package out of `dist/` (`--external`), as the cache's Redis backend.
 *
 * @module
 */
import { Data } from "effect";

/** Package of the Better Auth backend. */
export const BETTER_AUTH_PACKAGE = "@neotamia/ntplatform-auth-better-auth";

/**
 * `AUTH_BACKEND` chose a backend whose package is not installed: the production image ships only
 * the backends of its `AUTH_BACKENDS` build argument.
 */
export class AuthBackendNotInstalled extends Data.TaggedError("AuthBackendNotInstalled")<{
  readonly backend: "better-auth";
  readonly packageName: string;
}> {
  override get message(): string {
    return `AUTH_BACKEND=${this.backend} needs ${this.packageName}, which is not installed`;
  }
}

/** Whether `error` is Bun's failure to resolve the backend's package (or one of its entry points). */
export function isMissingPackage(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, specifier } = error as { readonly code?: unknown; readonly specifier?: unknown };
  return (
    code === "ERR_MODULE_NOT_FOUND" &&
    typeof specifier === "string" &&
    (specifier === BETTER_AUTH_PACKAGE || specifier.startsWith(`${BETTER_AUTH_PACKAGE}/`))
  );
}

/**
 * Runs a dynamic import of the backend's code.
 *
 * @throws AuthBackendNotInstalled when it cannot resolve the backend's package.
 */
export async function importBackend<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (isMissingPackage(error)) {
      throw new AuthBackendNotInstalled({ backend: "better-auth", packageName: BETTER_AUTH_PACKAGE });
    }
    throw error;
  }
}

/** The glue module, imported only when chosen: a host that does not choose it never resolves it. */
export const loadBetterAuth = () => importBackend(() => import("./better-auth"));

import { describe, expect, test } from "bun:test";
import { AuthBackendNotInstalled, importBackend, isMissingPackage } from "@/auth/load";

/** What Bun throws when an import cannot resolve a package. */
const unresolved = (specifier: string) =>
  Object.assign(new Error(`Cannot find package '${specifier}'`), { code: "ERR_MODULE_NOT_FOUND", specifier });

describe("loading the Better Auth backend", () => {
  test("a host installed without the package fails with one clear error", async () => {
    for (const specifier of ["@neotamia/ntplatform-auth-better-auth", "@neotamia/ntplatform-auth-better-auth/cli"]) {
      // oxlint-disable-next-line no-await-in-loop
      await expect(importBackend(() => Promise.reject(unresolved(specifier)))).rejects.toBeInstanceOf(
        AuthBackendNotInstalled
      );
    }
  });

  test("any other failure stays what it is", async () => {
    const other = unresolved("better-auth/minimal");
    expect(isMissingPackage(other)).toBe(false);
    await expect(importBackend(() => Promise.reject(other))).rejects.toBe(other);
    const broken = new TypeError("broken module");
    await expect(importBackend(() => Promise.reject(broken))).rejects.toBe(broken);
    expect(await importBackend(async () => "loaded")).toBe("loaded");
  });
});

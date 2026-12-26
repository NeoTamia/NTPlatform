import { expect, test } from "bun:test";
import { JOBS_PACKAGES, JobsBackendNotInstalled, importBackend, loadJobsBackend } from "@/jobs";

test("a backend whose package is not installed fails with JobsBackendNotInstalled", async () => {
  // What Bun throws for a package that is not installed, as the image without `bullmq` has it.
  const notInstalled = Object.assign(new Error("Cannot find package"), {
    specifier: JOBS_PACKAGES.bullmq,
    code: "ERR_MODULE_NOT_FOUND",
  });
  const missing = await importBackend("bullmq", () => Promise.reject(notInstalled)).catch((error: unknown) => error);
  expect(missing).toBeInstanceOf(JobsBackendNotInstalled);
  expect((missing as JobsBackendNotInstalled).backend).toBe("bullmq");
});

test("a backend whose own dependency is missing fails with Bun's error, unchanged", async () => {
  // A variable, so that the type checker does not look for the module.
  const absent = "@neotamia/ntplatform-not-a-package";
  const dependency = await importBackend("bullmq", () => import(absent)).catch((error: unknown) => error);
  expect(dependency).not.toBeInstanceOf(JobsBackendNotInstalled);
  expect((dependency as { code?: string }).code).toBe("ERR_MODULE_NOT_FOUND");
});

test("JOBS_BACKEND=none loads nothing", async () => {
  expect(await loadJobsBackend({ backend: "none" }, "postgres://unused/unused")).toBeUndefined();
});

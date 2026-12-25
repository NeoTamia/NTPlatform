import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { PluginLoadFailureListSchema } from "@neotamia/ntplatform-contracts";
import { DuplicatePlugin, ReplaceFailed } from "@neotamia/ntplatform-core";
import {
  FileSystemError,
  ImportFailed,
  ImportTimeout,
  InvalidManifest,
  InvalidPluginExport,
  NotAllowed,
  type RecordedLoadFailure,
} from "@neotamia/ntplatform-core/discovery";
import { createPlatformAbility, type PlatformRule } from "@neotamia/ntplatform-sdk/abilities";
import { Effect, Layer, Schema } from "effect";
import { RequestAbilities } from "@/abilities";
import { describeLoadFailure, describeLoadFailures } from "@/load-failures";
import { admin, makeHost, problemOf } from "./support";

const directory = "/srv/host/plugins";
const since = new Date("2026-12-01T10:00:00.000Z");
const secret = "postgres://admin:hunter2@db.internal/main";

/** An import whose module threw an error that names a secret, with its stack. */
const leaky = (): RecordedLoadFailure => ({
  path: join(directory, "leaky"),
  error: new ImportFailed({ path: join(directory, "leaky", "src", "plugin.ts"), cause: new TypeError(secret) }),
  since,
});

const failures: RecordedLoadFailure[] = [
  {
    path: join(directory, "stranger"),
    error: new NotAllowed({ id: "stranger", path: join(directory, "stranger") }),
    since,
  },
  {
    path: join(directory, "@acme", "broken"),
    error: new InvalidManifest({
      path: join(directory, "@acme", "broken"),
      reason: "package.json is missing or is not valid JSON",
    }),
    since: new Date("2026-11-30T08:00:00.000Z"),
  },
  leaky(),
];

const abilitiesOf = (...rules: PlatformRule[]) =>
  Layer.succeed(RequestAbilities, { forRequest: () => Effect.succeed(createPlatformAbility(rules)) });

describe("GET /api/v1/plugin-load-failures", () => {
  test("answers an empty list without a loader", async () => {
    const { request } = makeHost();
    const response = await request("/api/v1/plugin-load-failures", { headers: admin });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([]);
  });

  test("lists the loader's failures, oldest first, as the contract describes them", async () => {
    const { request } = makeHost({ loadFailures: Effect.sync(() => describeLoadFailures(failures, { directory })) });
    const response = await request("/api/v1/plugin-load-failures", { headers: admin });
    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    expect(Schema.is(PluginLoadFailureListSchema)(body)).toBe(true);
    expect(body).toEqual([
      {
        source: "directory",
        package: "@acme/broken",
        error: "InvalidManifest",
        installed: false,
        message: "Invalid plugin package: package.json is missing or is not valid JSON",
        since: "2026-11-30T08:00:00.000Z",
      },
      {
        source: "directory",
        package: "stranger",
        pluginId: "stranger",
        error: "NotAllowed",
        installed: false,
        message: 'Plugin "stranger" is not on the allowlist: its code was not run',
        since: "2026-12-01T10:00:00.000Z",
      },
      {
        source: "directory",
        package: "leaky",
        error: "ImportFailed",
        installed: false,
        message: "Cannot import the plugin module (TypeError)",
        since: "2026-12-01T10:00:00.000Z",
      },
    ]);
  });

  test("never serves the raw cause, a stack or an absolute path", async () => {
    const { request } = makeHost({ loadFailures: Effect.sync(() => describeLoadFailures(failures, { directory })) });
    const text = await (await request("/api/v1/plugin-load-failures", { headers: admin })).text();
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("stack");
    expect(text).not.toContain("    at ");
    expect(text).not.toContain(directory);
  });

  test("is 403 FORBIDDEN without the right to read every plugin", async () => {
    const denied = [
      makeHost({ loadFailures: Effect.succeed(describeLoadFailures(failures, { directory })) }),
      // Rules on plugin fields have nothing to match on a package that never became a plugin.
      makeHost({ abilities: abilitiesOf({ action: "read", subject: "Plugin", conditions: { id: "stranger" } }) }),
      makeHost({
        abilities: abilitiesOf(
          { action: "read", subject: "Plugin" },
          { action: "read", subject: "Plugin", conditions: { id: "other" }, inverted: true }
        ),
      }),
    ];
    const responses = await Promise.all(denied.map(({ request }) => request("/api/v1/plugin-load-failures")));
    for (const response of responses) expect(response.status).toBe(403);
    for (const body of await Promise.all(responses.map(problemOf))) {
      expect(body).toMatchObject({ type: "forbidden", code: "FORBIDDEN", status: 403 });
    }
    const allowed = makeHost({ abilities: abilitiesOf({ action: "read", subject: "Plugin" }) });
    expect((await allowed.request("/api/v1/plugin-load-failures")).status).toBe(200);
  });

  test("leaves a plugin named `failures` to /api/v1/plugins/:id", async () => {
    const { request } = makeHost();
    const response = await request("/api/v1/plugins/failures", { headers: admin });
    expect(response.status).toBe(404);
    expect(await problemOf(response)).toMatchObject({ code: "UNKNOWN_PLUGIN" });
  });
});

const describeAt = (path: string, error: RecordedLoadFailure["error"], sources = {}) =>
  describeLoadFailure({ path, error, since }, sources);

describe("describeLoadFailure", () => {
  test("says whether a plugin is installed from the package", () => {
    const error = new ImportFailed({ path: join(directory, "greeter", "src", "plugin.ts"), cause: new SyntaxError() });
    const described = describeLoadFailures(
      [
        { path: join(directory, "greeter"), error, since },
        { path: join(directory, "stranger"), error: new NotAllowed({ id: "stranger", path: "" }), since },
      ],
      // Given as the loader holds it, not resolved.
      { directory, installed: [`${directory}/./greeter`] }
    );
    expect(described.map(({ package: name, installed }) => [name, installed])).toEqual([
      ["greeter", true],
      ["stranger", false],
    ]);
  });

  test("names a package by where the loader found it", () => {
    const hostPackage = "/srv/host/package.json";
    const error = new DuplicatePlugin({ id: "notes" });
    expect(describeAt(join(directory, "notes"), error, { directory })).toMatchObject({
      source: "directory",
      package: "notes",
    });
    expect(describeAt(directory, error, { directory })).toMatchObject({ source: "directory", package: "." });
    expect(
      describeAt("/srv/host/node_modules/.bun/@acme+notes@1.0.0/node_modules/@acme/notes", error, {
        directory,
        hostPackage,
      })
    ).toMatchObject({ source: "dependency", package: "@acme/notes" });
    expect(describeAt(hostPackage, error, { hostPackage })).toMatchObject({
      source: "dependency",
      package: "package.json",
    });
    expect(describeAt("/opt/elsewhere/notes", error, { directory })).toMatchObject({
      source: "path",
      package: "notes",
    });
  });

  test("never serves what a new version's enable threw", () => {
    const thrown = "ENOENT: no such file or directory, open '/run/secrets/stripe'";
    const error = new ReplaceFailed({
      id: "notes",
      reason: thrown,
      restored: true,
      current: "previous",
      failure: "error",
    });
    const { message } = describeAt(join(directory, "notes"), error, { directory });
    expect(message).not.toContain("ENOENT");
    expect(message).not.toContain("/run/secrets");
  });

  test("writes messages without paths or raw causes", () => {
    const path = join(directory, "notes");
    const module = join(path, "src", "plugin.ts");
    const cases: [RecordedLoadFailure["error"], string][] = [
      [
        new ImportFailed({ path: module, cause: new ImportTimeout({ milliseconds: 30_000 }) }),
        "Cannot import the plugin module: the import did not finish within 30000 ms",
      ],
      // Shaped like a timeout, but not one: a module's own error.
      [
        new ImportFailed({ path: module, cause: Object.assign(new Error("secret"), { _tag: "ImportTimeout" }) }),
        "Cannot import the plugin module (Error)",
      ],
      [
        new ImportFailed({ path: module, cause: new SyntaxError("x") }),
        "Cannot import the plugin module (SyntaxError)",
      ],
      [
        new ImportFailed({ path: module, cause: Object.assign(new Error("x"), { name: "sk_live_4242" }) }),
        "Cannot import the plugin module (it threw an error)",
      ],
      [new ImportFailed({ path: module, cause: "a string" }), "Cannot import the plugin module (it threw an error)"],
      [
        new InvalidPluginExport({ path: module, reason: 'it exports plugin "other", package.json declares "notes"' }),
        'Invalid plugin module: it exports plugin "other", package.json declares "notes"',
      ],
      [
        new InvalidManifest({ path, reason: `cannot read ${path}/package.json` }),
        "Invalid plugin package: cannot read ./package.json",
      ],
      [new FileSystemError({ path, cause: new Error(secret) }), "A directory or file of the package could not be read"],
      [
        new ReplaceFailed({
          id: "notes",
          reason: "no database",
          restored: true,
          current: "previous",
          failure: "error",
        }),
        'The new version of "notes" did not start (its enable failed); the previous version runs again',
      ],
      [
        new ReplaceFailed({ id: "notes", reason: "x", restored: false, current: "previous", failure: "timeout" }),
        'The new version of "notes" did not start (its enable timed out); the previous version did not restart either',
      ],
      [
        new ReplaceFailed({ id: "notes", reason: "x", restored: false, current: "new", failure: "pending" }),
        'The new version of "notes" did not start (its migrations still run); the new version stays in place until its migrations finish',
      ],
      [
        new ReplaceFailed({ id: "notes", reason: "waits for Database", restored: true, current: "previous" }),
        'The new version of "notes" did not start; the previous version runs again',
      ],
    ];
    for (const [error, message] of cases) expect(describeAt(path, error, { directory }).message).toBe(message);
    expect(describeAt(path, new InvalidManifest({ path, reason: "x".repeat(2000) })).message).toHaveLength(500);
  });
});

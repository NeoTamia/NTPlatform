import { describe, expect, test } from "bun:test";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { FileSystemError } from "@neotamia/ntplatform-core/discovery";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import {
  manifest,
  paths,
  pluginPackage,
  recorder,
  setup,
  useTemporaryDirectory,
  writePackage,
} from "./support/plugins";

useTemporaryDirectory();

describe("discovery", () => {
  test("loads the plugins of the directory and of the host dependencies, hoisted or not", async () => {
    const { plugins, tmp } = paths;
    await pluginPackage(join(plugins, "alpha"));
    await pluginPackage(join(plugins, "@acme", "beta"));
    await writePackage(join(plugins, "library"), { "package.json": JSON.stringify({ name: "library" }) });
    await writePackage(join(plugins, "pages"), {
      "package.json": JSON.stringify({ name: "pages", ntplatform: { id: "pages", dashboard: "./dashboard" } }),
    });
    const host = join(tmp, "apps", "host");
    await writePackage(host, {
      "package.json": JSON.stringify({
        name: "host",
        dependencies: { gamma: "1.0.0", delta: "1.0.0", "left-pad": "1.0.0" },
      }),
    });
    await pluginPackage(join(host, "node_modules", "gamma"));
    // Hoisted to the workspace root, as a flat install does.
    await pluginPackage(join(tmp, "apps", "node_modules", "delta"));
    await writePackage(join(host, "node_modules", "left-pad"), {
      "package.json": JSON.stringify({ name: "left-pad" }),
    });

    const { events, run } = await setup({ hostPackage: join(host, "package.json") });
    const report = await run(loader => loader.discover);
    expect(report.failed).toEqual([]);
    expect(report.installed.map(status => status.id).toSorted()).toEqual(["alpha", "beta", "delta", "gamma"]);
    expect(report.installed.every(status => status.state === "registered")).toBe(true);

    await run((_, manager) => manager.enableAll);
    expect(events.toSorted()).toEqual(["alpha open", "beta open", "delta open", "gamma open"]);
  });

  test("registers the packages in code point order, whatever order the filesystem lists them in", async () => {
    await Promise.all(["bravo", "alpha", "charlie"].map(id => pluginPackage(join(paths.plugins, id))));
    // A filesystem that lists the directory backwards.
    const { run } = await setup(
      {},
      {
        files: shape => ({
          ...shape,
          readDirectory: path => Effect.map(shape.readDirectory(path), names => names.toSorted().toReversed()),
        }),
      }
    );
    const report = await run(loader => loader.discover);
    expect(report.installed.map(status => status.id)).toEqual(["alpha", "bravo", "charlie"]);
  });

  test("a second discovery skips the packages already installed", async () => {
    await pluginPackage(join(paths.plugins, "alpha"));
    const { run } = await setup();
    await run(loader => loader.discover);
    await pluginPackage(join(paths.plugins, "beta"));
    const again = await run(loader => loader.discover);
    expect(again).toMatchObject({ failed: [], installed: [{ id: "beta" }] });
  });

  test("reports invalid packages and loads the others", async () => {
    const { plugins } = paths;
    const marker = "ntplatformEscapeRan";
    await pluginPackage(join(plugins, "good"));
    await writePackage(join(plugins, "bad-export"), {
      "package.json": manifest("bad-export"),
      "src/plugin.ts": `export default { id: "bad-export", name: "Bad" };`,
    });
    await writePackage(join(plugins, "bad-manifest"), {
      "package.json": JSON.stringify({ name: "bad-manifest", ntplatform: { id: "Bad_Id", plugin: "./src/plugin.ts" } }),
      "src/plugin.ts": "",
    });
    await writePackage(join(plugins, "throws"), {
      "package.json": manifest("throws"),
      "src/plugin.ts": `throw new Error("cannot start");`,
    });
    await writePackage(join(plugins, "impostor"), {
      "package.json": manifest("impostor"),
      "src/plugin.ts": recorder("someone-else"),
    });
    await writePackage(join(plugins, "climbs"), {
      "package.json": JSON.stringify({ name: "climbs", ntplatform: { id: "climbs", plugin: "../good/src/plugin.ts" } }),
    });
    // The manifest schema cannot see a symbolic link that leads out of the package.
    await writePackage(join(plugins, "escapes"), { "package.json": manifest("escapes") });
    await mkdir(join(plugins, "escapes", "src"));
    await symlink(join(plugins, "good", "src", "plugin.ts"), join(plugins, "escapes", "src", "plugin.ts"));
    // `"plugin": "."` would import the directory, which `main` sends outside the package.
    await writePackage(join(paths.tmp, "elsewhere"), { "evil.ts": `Reflect.set(globalThis, "${marker}", true);` });
    await writePackage(join(plugins, "dot"), {
      "package.json": JSON.stringify({
        name: "dot",
        main: "../../elsewhere/evil.ts",
        ntplatform: { id: "dot", plugin: "." },
      }),
    });
    await mkdir(join(plugins, "stray"));

    const { run, state } = await setup();
    const report = await run(loader => loader.discover);
    expect(report.installed.map(status => status.id)).toEqual(["good"]);
    const failures = Object.fromEntries(
      report.failed.map(({ path, error }) => [basename(path), { name: error.name, message: error.message }])
    );
    expect(failures).toMatchObject({
      "bad-export": { name: "InvalidPluginExport", message: expect.stringContaining("is not a plugin definition") },
      "bad-manifest": { name: "InvalidManifest", message: expect.stringContaining('at ["id"]') },
      climbs: { name: "InvalidManifest", message: expect.stringContaining("a relative path inside the package") },
      throws: { name: "ImportFailed" },
      impostor: { name: "InvalidPluginExport", message: expect.stringContaining('exports plugin "someone-else"') },
      escapes: { name: "InvalidManifest", message: expect.stringContaining("outside the package") },
      dot: { name: "InvalidManifest", message: expect.stringContaining("must be a file") },
      stray: { name: "InvalidManifest", message: expect.stringContaining("package.json is missing") },
    });
    expect(report.failed).toHaveLength(8);
    expect(Reflect.get(globalThis, marker)).toBeUndefined();
    expect(await state("good")).toBe("registered");
  });

  test("quotes the id a module exports only when it is a plugin id", async () => {
    const secret = "/run/secrets/token-XYZ";
    await writePackage(join(paths.plugins, "pretender"), {
      "package.json": manifest("pretender"),
      // A plain object: `definePlugin` would refuse the id at import.
      "src/plugin.ts": `import { Effect } from "effect";
export default { id: ${JSON.stringify(secret)}, name: "x", requires: [], provides: [], enable: Effect.void };`,
    });
    const { logs, run } = await setup();
    const report = await run(loader => loader.discover);
    expect(report.failed.map(({ error }) => error.message)).toEqual([
      expect.stringContaining('it exports another plugin, package.json declares "pretender"'),
    ]);
    expect(JSON.stringify(logs)).not.toContain(secret);
  });

  test("keeps the cause of an import failure for the caller, and logs only its class", async () => {
    await writePackage(join(paths.plugins, "throws"), {
      "package.json": manifest("throws"),
      "src/plugin.ts": `throw new TypeError("secret detail");`,
    });
    const { logs, run } = await setup();
    await run(loader => loader.discover);
    const [failure] = await run(loader => loader.failures);
    expect(failure?.error).toMatchObject({
      name: "ImportFailed",
      cause: { name: "TypeError", message: "secret detail" },
    });
    const line = logs.find(log => log.message === "plugin not loaded");
    expect(line?.data).toMatchObject({ error: "ImportFailed", cause: "TypeError" });
    expect(JSON.stringify(logs)).not.toContain("secret detail");
  });

  test("dates a failure with the Clock, from its first occurrence until the package fails another way (error or message)", async () => {
    const path = join(paths.plugins, "flaky");
    await writePackage(path, { "package.json": manifest("flaky"), "src/plugin.ts": "throw new Error();" });
    const { run } = await setup();
    const dates = await run(loader =>
      Effect.gen(function* () {
        const sinceNow = () =>
          Effect.map(loader.failures, ([failure]) => [failure?.error.name, failure?.since.getTime()]);
        yield* loader.discover;
        const first = yield* sinceNow();
        yield* TestClock.adjust("1 minute");
        yield* loader.discover;
        const again = yield* sinceNow();
        yield* Effect.promise(() => writePackage(path, { "package.json": "{" }));
        yield* TestClock.adjust("1 minute");
        yield* loader.discover;
        const other = yield* sinceNow();
        // Another reason for the same error: the package fails another way.
        yield* Effect.promise(() =>
          writePackage(path, { "package.json": manifest("flaky", { plugin: "./src/missing.ts" }) })
        );
        yield* TestClock.adjust("1 minute");
        yield* loader.discover;
        return [first, again, other, yield* sinceNow()];
      }).pipe(Effect.provide(TestClock.layer()))
    );
    expect(dates).toEqual([
      ["ImportFailed", 0],
      ["ImportFailed", 0],
      ["InvalidManifest", 120_000],
      ["InvalidManifest", 180_000],
    ]);
  });
});

test("files at the root and a scope that cannot be read do not stop the discovery", async () => {
  const { plugins } = paths;
  await pluginPackage(join(plugins, "good"));
  await pluginPackage(join(plugins, "@open", "scoped"));
  await mkdir(join(plugins, "@locked"));
  await writeFile(join(plugins, "README.md"), "# Plugins");
  await writeFile(join(plugins, "@notes.txt"), "notes");
  const locked = join(plugins, "@locked");
  const { run } = await setup(
    {},
    {
      // A scope the host may not read, whoever runs the tests.
      files: bun => ({
        ...bun,
        readDirectory: path =>
          path === locked ? Effect.fail(new FileSystemError({ path, cause: "EACCES" })) : bun.readDirectory(path),
      }),
    }
  );
  const report = await run(loader => loader.discover);
  expect(report.installed.map(status => status.id).toSorted()).toEqual(["good", "scoped"]);
  expect(report.failed.map(({ path, error }) => [path, error.name])).toEqual([[locked, "FileSystemError"]]);
});

describe("failures that no longer apply", () => {
  test("a package that failed and now declares only a dashboard leaves the failures", async () => {
    const path = join(paths.plugins, "pages");
    await writePackage(path, { "package.json": manifest("pages"), "src/plugin.ts": "throw new Error();" });
    const { run } = await setup();
    await run(loader => loader.discover);
    expect((await run(loader => loader.failures)).map(({ error }) => error.name)).toEqual(["ImportFailed"]);

    await writePackage(path, {
      "package.json": JSON.stringify({ name: "pages", ntplatform: { id: "pages", dashboard: "./dashboard" } }),
    });
    await run(loader => loader.discover);
    expect(await run(loader => loader.failures)).toEqual([]);
  });

  test("a scope, or the directory, that can be read again leaves the failures", async () => {
    const { plugins } = paths;
    await pluginPackage(join(plugins, "@open", "scoped"));
    const scope = join(plugins, "@open");
    const locked = new Set([scope]);
    const { run } = await setup(
      {},
      {
        files: bun => ({
          ...bun,
          readDirectory: path =>
            locked.has(path) ? Effect.fail(new FileSystemError({ path, cause: "EACCES" })) : bun.readDirectory(path),
        }),
      }
    );
    const failed = async () => (await run(loader => loader.failures)).map(({ path }) => path);
    await run(loader => loader.discover);
    expect(await failed()).toEqual([scope]);
    const [first] = await run(loader => loader.failures);
    // Still locked: the failure stays, with its date.
    await Bun.sleep(5);
    await run(loader => loader.discover);
    expect((await run(loader => loader.failures))[0]?.since).toEqual(first?.since ?? new Date(Number.NaN));
    locked.delete(scope);
    await run(loader => loader.discover);
    expect(await failed()).toEqual([]);

    locked.add(plugins);
    await run(loader => loader.discover);
    expect(await failed()).toEqual([plugins]);
    locked.delete(plugins);
    await run(loader => loader.discover);
    expect(await failed()).toEqual([]);
  });
});

describe("allowlist", () => {
  test("refuses a plugin that is not listed before running its code", async () => {
    const marker = "ntplatformUnlistedRan";
    await pluginPackage(join(paths.plugins, "listed"));
    await pluginPackage(join(paths.plugins, "unlisted"), "unlisted", {
      prelude: `Reflect.set(globalThis, "${marker}", true);`,
    });

    const { run } = await setup({ allow: { ids: ["listed"] } });
    const report = await run(loader => loader.discover);
    expect(report.installed.map(status => status.id)).toEqual(["listed"]);
    expect(report.failed.map(({ error }) => error.message)).toEqual([
      `Plugin "unlisted" at "${join(paths.plugins, "unlisted")}" is not on the allowlist`,
    ]);
    expect(Reflect.get(globalThis, marker)).toBeUndefined();
  });

  test("checks the real path, so a symbolic link cannot bring a package into an allowed directory", async () => {
    await pluginPackage(join(paths.plugins, "inside"));
    await pluginPackage(join(paths.tmp, "outside", "sneaky"));
    await symlink(join(paths.tmp, "outside", "sneaky"), join(paths.plugins, "sneaky"));

    const { run } = await setup({ allow: { paths: [paths.plugins] } });
    const report = await run(loader => loader.discover);
    expect(report.installed.map(status => status.id)).toEqual(["inside"]);
    expect(report.failed.map(({ error }) => error.name)).toEqual(["NotAllowed"]);
  });
});

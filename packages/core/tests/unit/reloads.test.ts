/**
 * Reloads that must happen, or must not, once a package failed, migrates, or writes files of its own.
 */
import { describe, expect, test } from "bun:test";
import { rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { MigrationFailed, MigrationLocked, ReplaceFailed, type PluginMigratorShape } from "@neotamia/ntplatform-core";
import { Cause, Duration, Effect, Exit, Scope } from "effect";
import {
  eventually,
  greeterSource,
  manifest,
  paths,
  pluginPackage,
  recorder,
  setup,
  stopped,
  ticker,
  useTemporaryDirectory,
  writeGreeter,
  writePackage,
} from "./support/plugins";

useTemporaryDirectory();

const count = (events: readonly string[], event: string) => events.filter(each => each === event).length;
const greeterFile = (file: string) => join(paths.plugins, "greeter", "src", file);

/** A loader with the greeter discovered, enabled and watched. */
async function watchedGreeter(options: Parameters<typeof setup>[0] = {}) {
  await writeGreeter("hello");
  const harness = await setup(options);
  await harness.run(loader => loader.discover);
  await harness.run((_, manager) => manager.enableAll);
  await harness.watch();
  return harness;
}

describe("a package that failed", () => {
  test("loads once the file with the error is fixed", async () => {
    const { state, watch } = await setup();
    await watch();
    await writePackage(join(paths.plugins, "typo"), {
      "package.json": manifest("typo"),
      "src/plugin.ts": "export default definePlugin({ id: ",
    });
    await eventually(async () => (await state("typo")) === "absent");
    await Bun.sleep(100);
    await pluginPackage(join(paths.plugins, "typo"));
    await eventually(async () => (await state("typo")) === "enabled");
  });

  test("loads once an import that timed out is fixed", async () => {
    const { run, state, watch } = await setup({ loadTimeout: "100 millis" });
    await watch();
    await pluginPackage(join(paths.plugins, "stuck"), "stuck", { prelude: "await new Promise(() => {});" });
    await eventually(async () => (await run(loader => loader.failures)).length === 1);
    await pluginPackage(join(paths.plugins, "stuck"));
    await eventually(async () => (await state("stuck")) === "enabled");
  });

  test("retries when its package.json is touched, for a cause outside the package", async () => {
    const { run, state, watch } = await setup();
    await watch();
    // It imports a file outside the package, which the watcher does not see appear.
    await pluginPackage(join(paths.plugins, "outside"), "outside", { prelude: 'import "../../../shared/util.ts";' });
    await eventually(async () => (await run(loader => loader.failures)).length === 1);
    await writePackage(join(paths.tmp, "shared"), { "util.ts": "export {};" });
    await Bun.sleep(100);
    expect(await state("outside")).toBe("absent");
    const later = new Date(Date.now() + 1000);
    await utimes(join(paths.plugins, "outside", "package.json"), later, later);
    await eventually(async () => (await state("outside")) === "enabled");
  });

  test("upgrades once a file that only the failed version read is fixed", async () => {
    const { events, run, watch } = await watchedGreeter();
    void watch;
    await writePackage(join(paths.plugins, "greeter"), {
      "src/broken.ts": "export const greeting = ;",
      "src/plugin.ts": greeterSource().replace('from "./greeting"', 'from "./broken"'),
    });
    await eventually(async () => (await run(loader => loader.failures)).length === 1);
    await writeFile(greeterFile("broken.ts"), `export const greeting = "mended";`);
    await eventually(() => events.includes("greeter open mended"));
  });
});

describe("files a package writes itself", () => {
  test("a plugin that regenerates a file it imports, with the same contents, is not reloaded again and again", async () => {
    await writePackage(join(paths.plugins, "regen"), {
      "package.json": manifest("regen"),
      "src/config.ts": `export const config = 1;`,
      "src/label.ts": `export const label = "one";`,
      "src/plugin.ts": recorder("regen", {
        prelude: `import { config } from "./config";\nimport { label } from "./label";\nimport { writeFileSync } from "node:fs";\nvoid config;`,
        body: `writeFileSync(new URL("./config.ts", import.meta.url), "export const config = 1;");
        probe.record("regen " + label);`,
      }),
    });
    const { events, run, watch } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await watch();

    await writeFile(join(paths.plugins, "regen", "src", "label.ts"), `export const label = "two";`);
    await eventually(() => events.includes("regen two"));
    // The outcome: the new code runs, and the reloads stop.
    await Bun.sleep(300);
    const settled = count(events, "regen open");
    await Bun.sleep(500);
    expect(count(events, "regen open")).toBe(settled);
    expect(settled).toBeLessThanOrEqual(3);
    expect(events.findLast(event => event.startsWith("regen ") && event !== "regen open")).toBe("regen two");
  });

  test("new code files of a running version retry a failed upgrade with a growing delay, reported once", async () => {
    const attempts = "growingAttempts";
    await writePackage(join(paths.plugins, "writer"), {
      "package.json": manifest("writer"),
      "src/plugin.ts": recorder("writer", {
        body: `
        const { writeFileSync, mkdirSync } = yield* Effect.promise(() => import("node:fs"));
        const root = new URL("..", import.meta.url).pathname;
        mkdirSync(root + "cache", { recursive: true });
        let n = 0;
        yield* Effect.forkScoped(Effect.forever(Effect.andThen(Effect.sync(() => {
          n++;
          writeFileSync(root + "cache/" + n + ".ts", "export {};");
          writeFileSync(root + "cache/" + n + ".txt", "");
        }), Effect.sleep("20 millis"))));`,
      }),
    });
    const { logs, run, watch } = await setup({ retryDelay: "300 millis", watchMaxWait: "100 millis" });
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await watch();

    await writeFile(
      join(paths.plugins, "writer", "src", "plugin.ts"),
      `Reflect.set(globalThis, "${attempts}", (Reflect.get(globalThis, "${attempts}") ?? 0) + 1);\nthrow new Error("broken");`
    );
    await eventually(() => Reflect.get(globalThis, attempts) === 1);
    await Bun.sleep(1200);
    const tried = Reflect.get(globalThis, attempts);
    expect(typeof tried === "number" && tried >= 2 && tried <= 4).toBe(true);
    const warnings = logs.filter(log => log.message === "plugin not loaded");
    expect(warnings).toHaveLength(1);
  });
});

/**
 * A migrator whose first run of `slowFolder` takes `millis` (a retry finds the migrations applied),
 * and whose first run of `lockedFolder` is locked by another host.
 */
function migrator({ slowFolder = "", millis = 0, lockedFolder = "", failsAfterLock = false } = {}) {
  const runs: string[] = [];
  let locked = false;
  const shape: PluginMigratorShape = {
    migrate: ({ pluginId, folder }) =>
      Effect.gen(function* () {
        runs.push(folder);
        if (folder === lockedFolder && !locked) {
          locked = true;
          return yield* new MigrationLocked({ pluginId, waited: Duration.millis(10) });
        }
        if (folder === lockedFolder && failsAfterLock) {
          return yield* new MigrationFailed({ pluginId, cause: new Error("syntax error") });
        }
        if (folder === slowFolder && runs.filter(run => run === folder).length === 1) yield* Effect.sleep(millis);
      }),
  };
  return { runs, shape };
}

const migrating = (label: string, folder: string, prelude = "") =>
  recorder("notes", { fields: `migrations: "${folder}",`, prelude, body: `probe.record("${label}");` });

test("files a running version writes that cannot be imported (.log, .bin) do not retry a failed upgrade", async () => {
  const attempts = "textAttempts";
  await writePackage(join(paths.plugins, "texter"), {
    "package.json": manifest("texter"),
    "src/plugin.ts": recorder("texter", {
      body: `
      const { writeFileSync, mkdirSync } = yield* Effect.promise(() => import("node:fs"));
      const root = new URL("..", import.meta.url).pathname;
      let n = 0;
      yield* Effect.forkScoped(Effect.forever(Effect.andThen(Effect.sync(() => {
        writeFileSync(root + "note-" + ++n + ".log", "");
        mkdirSync(root + "data", { recursive: true });
        writeFileSync(root + "data/upload-" + n + ".bin", "");
      }), Effect.sleep("20 millis"))));`,
    }),
  });
  const { run, watch } = await setup({ retryDelay: "50 millis", watchMaxWait: "100 millis" });
  await run(loader => loader.discover);
  await run((_, manager) => manager.enableAll);
  await watch();

  await writeFile(
    join(paths.plugins, "texter", "src", "plugin.ts"),
    `Reflect.set(globalThis, "${attempts}", (Reflect.get(globalThis, "${attempts}") ?? 0) + 1);\nthrow new Error("broken");`
  );
  await eventually(() => Number(Reflect.get(globalThis, attempts)) >= 1);
  // The outcome: a bounded number of attempts, then none while the files keep coming.
  await Bun.sleep(300);
  const settled = Reflect.get(globalThis, attempts);
  await Bun.sleep(700);
  expect(Reflect.get(globalThis, attempts)).toBe(settled);
  expect(Number(settled)).toBeLessThanOrEqual(2);
});

describe("upgrades held back by migrations", () => {
  test("keeps the new version loaded while its migrations run, then starts it", async () => {
    const v1 = join(paths.tmp, "migrations-v1");
    const v2 = join(paths.tmp, "migrations-v2");
    const slow = migrator({ slowFolder: v2, millis: 300 });
    await writePackage(join(paths.plugins, "notes"), {
      "package.json": manifest("notes"),
      "src/plugin.ts": migrating("v1 started", v1),
    });
    const { events, run, state } = await setup(
      { retryDelay: "200 millis" },
      { migrator: slow.shape, migrationTimeout: "50 millis" }
    );
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);

    await writeFile(join(paths.plugins, "notes", "src", "plugin.ts"), migrating("v2 started", v2, ticker("notesV2")));
    expect(await run(loader => Effect.flip(loader.upgrade("notes")))).toMatchObject({
      _tag: "ReplaceFailed",
      current: "new",
      failure: "pending",
    });
    // The manager holds the new version: its modules stay loaded.
    expect(await stopped("notesV2")).toBe(false);
    await eventually(async () => (await state("notes")) === "enabled");
    expect(events).toContain("v2 started");
    // Once it started, nothing says it failed any more.
    expect(await run(loader => loader.failures)).toEqual([]);
  });

  test("a new version that a periodic retry started first is not started again, and leaves no failure", async () => {
    const v1 = join(paths.tmp, "migrations-v1");
    const v2 = join(paths.tmp, "migrations-v2");
    const slow = migrator({ slowFolder: v2, millis: 300 });
    await writePackage(join(paths.plugins, "notes"), {
      "package.json": manifest("notes"),
      "src/plugin.ts": migrating("v1 started", v1),
    });
    const { events, logs, run, state } = await setup(
      { retryDelay: "600 millis" },
      { migrator: slow.shape, migrationTimeout: "50 millis" }
    );
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await writeFile(join(paths.plugins, "notes", "src", "plugin.ts"), migrating("v2 started", v2));
    await run(loader => Effect.flip(loader.upgrade("notes")));
    // What `retryFailedPlugins` does on its checks, before the loader's first retry: nothing while
    // the migrations run, then a start once they ended.
    expect(await run((_, manager) => manager.retryFailed())).toEqual([]);
    await eventually(async () => (await run((_, manager) => manager.retryFailed())).length > 0);
    expect(await state("notes")).toBe("enabled");
    // Past the loader's first retry: it saw the plugin running.
    await Bun.sleep(800);
    expect(count(events, "v2 started")).toBe(1);
    expect(logs.some(log => log.message === "plugin upgrade retried")).toBe(false);
    expect(await run(loader => loader.failures)).toEqual([]);
  });

  test("retries an upgrade that another host's migrations held back", async () => {
    const v1 = join(paths.tmp, "migrations-v1");
    const v2 = join(paths.tmp, "migrations-v2");
    const locked = migrator({ lockedFolder: v2 });
    await writePackage(join(paths.plugins, "notes"), {
      "package.json": manifest("notes"),
      "src/plugin.ts": migrating("v1 started", v1),
    });
    const { events, logs, run } = await setup({ retryDelay: "100 millis" }, { migrator: locked.shape });
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);

    await writeFile(join(paths.plugins, "notes", "src", "plugin.ts"), migrating("v2 started", v2));
    expect(await run(loader => Effect.flip(loader.upgrade("notes")))).toMatchObject({
      _tag: "ReplaceFailed",
      current: "previous",
      failure: "locked",
    });
    await eventually(() => events.includes("v2 started"));
    expect(logs.some(log => log.message === "plugin upgrade retried")).toBe(true);
    expect(locked.runs.filter(folder => folder === v2)).toHaveLength(2);
  });
});

describe("closing the loader", () => {
  test("unregisters its plugins and releases every module at once, retiring ones included", async () => {
    await pluginPackage(join(paths.plugins, "closing"), "closing", { prelude: ticker("closingV1") });
    const { close, run, manager } = await setup({ releaseDelay: "1 minute" });
    await run(loader => loader.discover);
    await run((_, m) => m.enableAll);
    await pluginPackage(join(paths.plugins, "closing"), "closing", { prelude: ticker("closingV2") });
    await run(loader => loader.upgrade("closing"));
    // The previous version waits out its release delay.
    expect(await stopped("closingV1")).toBe(false);

    await close();
    expect(await Effect.runPromise(manager.list)).toEqual([]);
    expect(await stopped("closingV1")).toBe(true);
    expect(await stopped("closingV2")).toBe(true);
  });
});

describe("races and leftovers", () => {
  test("an explicit upgrade of a change the watcher also sees restarts once", async () => {
    const { events, run } = await watchedGreeter({ watchDebounce: "150 millis" });
    await writeGreeter("again");
    // Past the margin a file's timestamp may lag the clock by, but before the watcher's batch.
    await Bun.sleep(50);
    await run(loader => loader.upgrade("greeter"));
    await Bun.sleep(400);
    expect(count(events, "greeter open again")).toBe(1);
  });

  test("an install still running when the watcher comes leaves no failure", async () => {
    const { logs, run, watch } = await setup();
    await watch();
    const path = await pluginPackage(join(paths.plugins, "slowpoke"), "slowpoke", {
      prelude: "await Bun.sleep(200);",
    });
    await run(loader => loader.install(path));
    await Bun.sleep(200);
    expect(await run(loader => loader.failures)).toEqual([]);
    expect(logs.filter(log => log.message === "plugin not loaded")).toEqual([]);
  });

  test("forgets the failed upgrade of a package once it is removed", async () => {
    const { run, state } = await watchedGreeter();
    await writeFile(greeterFile("plugin.ts"), "export default {};");
    await eventually(async () => (await run(loader => loader.failures)).length === 1);
    await rm(join(paths.plugins, "greeter"), { recursive: true });
    await eventually(async () => (await state("greeter")) === "absent");
    await eventually(async () => (await run(loader => loader.failures)).length === 0);
  });

  test("a package uninstalled on request stays so until its package.json changes or is touched", async () => {
    const { run, state } = await watchedGreeter();
    await run(loader => loader.uninstall("greeter"));
    await writeFile(greeterFile("greeting.ts"), `export const greeting = "touched";`);
    await Bun.sleep(300);
    expect(await state("greeter")).toBe("absent");

    await writeFile(
      join(paths.plugins, "greeter", "package.json"),
      JSON.stringify({ name: "greeter", version: "2.0.0", ntplatform: { id: "greeter", plugin: "./src/plugin.ts" } })
    );
    await eventually(async () => (await state("greeter")) === "enabled");
  });
});

/** A greeter whose `enable` takes 400 ms, and says when it starts. */
const slowEnable = (greeting: string) =>
  writePackage(join(paths.plugins, "greeter"), {
    "src/greeting.ts": `export const greeting = "${greeting}";`,
    "src/plugin.ts": greeterSource({
      enable: 'probe.record("enabling " + greeting);\n    yield* Effect.sleep("400 millis");',
    }),
  });

describe("fourth review", () => {
  test("a crash log written by each failed attempt does not retry it", async () => {
    const attempts = "crashAttempts";
    const { watch } = await setup({ watchMaxWait: "100 millis" });
    await watch();
    await writePackage(join(paths.plugins, "crashy"), {
      "package.json": manifest("crashy"),
      "src/plugin.ts": `
        import { writeFileSync } from "node:fs";
        Reflect.set(globalThis, "${attempts}", (Reflect.get(globalThis, "${attempts}") ?? 0) + 1);
        writeFileSync(new URL("../crash-" + Date.now() + ".log", import.meta.url), "boom");
        throw new Error("boom");`,
    });
    await eventually(() => Number(Reflect.get(globalThis, attempts)) >= 1);
    await Bun.sleep(400);
    const settled = Reflect.get(globalThis, attempts);
    await Bun.sleep(800);
    expect(Reflect.get(globalThis, attempts)).toBe(settled);
    expect(Number(settled)).toBeLessThanOrEqual(2);
  });

  test("a save made during the enable of the version before it is loaded, twice in a row", async () => {
    await writeGreeter("one");
    await slowEnable("one");
    const { events, run, watch } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await watch();

    await slowEnable("two");
    await eventually(() => events.includes("enabling two"));
    // Saved while "two" starts: its import read "two", so "three" must load next.
    await writeFile(greeterFile("greeting.ts"), `export const greeting = "three";`);
    await eventually(() => events.includes("enabling three"));
    await writeFile(greeterFile("greeting.ts"), `export const greeting = "four";`);
    await eventually(() => events.includes("greeter open four"), Date.now() + 5000);
  });

  test("a plugin disabled by hand while its migrations are pending stays disabled", async () => {
    const v1 = join(paths.tmp, "migrations-v1");
    const v2 = join(paths.tmp, "migrations-v2");
    const slow = migrator({ slowFolder: v2, millis: 300 });
    await writePackage(join(paths.plugins, "notes"), {
      "package.json": manifest("notes"),
      "src/plugin.ts": migrating("v1 started", v1),
    });
    const { run, state } = await setup(
      { retryDelay: "200 millis" },
      { migrator: slow.shape, migrationTimeout: "50 millis" }
    );
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await writeFile(join(paths.plugins, "notes", "src", "plugin.ts"), migrating("v2 started", v2));
    await run(loader => Effect.flip(loader.upgrade("notes")));
    await run((_, manager) => manager.disable("notes"));
    // Past the retries' first delays: none of them enables it.
    await Bun.sleep(900);
    expect(await state("notes")).toBe("disabled");
  });

  test("an upgrade retried after a lock reports a failure of another kind", async () => {
    const v1 = join(paths.tmp, "migrations-v1");
    const v2 = join(paths.tmp, "migrations-v2");
    const broken = migrator({ lockedFolder: v2, failsAfterLock: true });
    await writePackage(join(paths.plugins, "notes"), {
      "package.json": manifest("notes"),
      "src/plugin.ts": migrating("v1 started", v1),
    });
    const { run, state } = await setup({ retryDelay: "100 millis" }, { migrator: broken.shape });
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await writeFile(join(paths.plugins, "notes", "src", "plugin.ts"), migrating("v2 started", v2));
    await run(loader => Effect.flip(loader.upgrade("notes")));
    await eventually(async () =>
      (await run(loader => loader.failures)).some(
        ({ error }) => error instanceof ReplaceFailed && error.failure === "migration"
      )
    );
    expect(await state("notes")).toBe("enabled");
  });

  test("closing the loader after the manager still releases every module", async () => {
    await pluginPackage(join(paths.plugins, "late"), "late", { prelude: ticker("lateTicks") });
    const { close, manager, run } = await setup();
    await run(loader => loader.discover);
    await run((_, m) => m.enableAll);
    await Effect.runPromise(manager.close);
    await close();
    expect(await stopped("lateTicks")).toBe(true);
  });

  test("a closed loader runs no operation, and its watcher installs nothing", async () => {
    const { close, loader, logs, state, watch } = await setup();
    await watch();
    await close();
    const path = await pluginPackage(join(paths.plugins, "afterwards"));
    const exit = await Effect.runPromiseExit(loader.install(path));
    expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
    await Bun.sleep(300);
    expect(await state("afterwards")).toBe("absent");
    expect(logs.filter(log => log.message === "plugin watcher batch failed")).toEqual([]);
  });
});

describe("fifth review", () => {
  test("an import of a file renamed since an earlier load fails, and says to restart the host", async () => {
    const { logs, run } = await watchedGreeter();
    await rename(greeterFile("greeting.ts"), greeterFile("greeting.js"));
    await writeFile(greeterFile("plugin.ts"), greeterSource());
    const error = await run(loader => Effect.flip(loader.upgrade("greeter")));
    expect(error).toMatchObject({ _tag: "ImportFailed", missing: greeterFile("greeting.ts") });
    expect(logs.some(log => log.message.includes("restart the host to pick up renamed files"))).toBe(true);
  });

  test("a version that went stale while discover loaded it reloads once the watcher starts", async () => {
    await writeGreeter("first");
    // The module rewrites the greeting it imported: the code that runs is not what is on disk.
    await writeFile(
      greeterFile("plugin.ts"),
      `import { writeFileSync } from "node:fs";\nwriteFileSync(new URL("./greeting.ts", import.meta.url), 'export const greeting = "second";');\n${greeterSource()}`
    );
    const { events, run, watch } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    expect(events).toEqual(["greeter open first"]);
    await watch();
    await eventually(() => events.includes("greeter open second"));
  });

  test("an edit of a file a failed attempt read retries at once, whatever the delay", async () => {
    const { state, watch } = await setup({ retryDelay: "10 seconds" });
    await watch();
    await writePackage(join(paths.plugins, "eager"), {
      "package.json": manifest("eager"),
      "src/plugin.ts": "export default definePlugin({ id: ",
    });
    await Bun.sleep(150);
    await writeFile(join(paths.plugins, "eager", "src", "plugin.ts"), "throw new Error('still wrong');");
    await Bun.sleep(150);
    await pluginPackage(join(paths.plugins, "eager"));
    await eventually(async () => (await state("eager")) === "enabled", Date.now() + 2000);
  });

  test("a failed package that imports a TOML file retries when that file is fixed", async () => {
    const { run, state, watch } = await setup();
    await watch();
    await writePackage(join(paths.plugins, "configured"), {
      "package.json": manifest("configured"),
      "src/config.toml": "name = ",
      "src/plugin.ts": recorder("configured", { prelude: 'import config from "./config.toml";\nvoid config;' }),
    });
    // Once the attempt failed: an import that fails to parse it does not list the TOML file, so a fix
    // that lands during the attempt is taken for the attempt's own output, and retries nothing.
    await eventually(async () => (await run(loader => loader.failures)).length === 1);
    await writeFile(join(paths.plugins, "configured", "src", "config.toml"), 'name = "fine"');
    await eventually(async () => (await state("configured")) === "enabled");
  });

  test("a pending start that then fails otherwise replaces the pending failure", async () => {
    const v1 = join(paths.tmp, "migrations-v1");
    const v2 = join(paths.tmp, "migrations-v2");
    let v2Runs = 0;
    const shape: PluginMigratorShape = {
      migrate: ({ pluginId, folder }) =>
        Effect.gen(function* () {
          if (folder !== v2) return;
          v2Runs++;
          // The first run outlives the manager's wait; the next one fails.
          if (v2Runs === 1) return yield* Effect.sleep(300);
          return yield* new MigrationFailed({ pluginId, cause: new Error("syntax error") });
        }),
    };
    await writePackage(join(paths.plugins, "notes"), {
      "package.json": manifest("notes"),
      "src/plugin.ts": migrating("v1 started", v1),
    });
    const { run } = await setup({ retryDelay: "400 millis" }, { migrator: shape, migrationTimeout: "50 millis" });
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await writeFile(join(paths.plugins, "notes", "src", "plugin.ts"), migrating("v2 started", v2));
    expect(await run(loader => Effect.flip(loader.upgrade("notes")))).toMatchObject({ failure: "pending" });
    await eventually(async () =>
      (await run(loader => loader.failures)).some(
        ({ error }) => error instanceof ReplaceFailed && error.failure === "migration"
      )
    );
  });

  test("a lazily imported module rewritten with the same contents does not reload", async () => {
    await writePackage(join(paths.plugins, "lazy"), {
      "package.json": manifest("lazy"),
      "src/part.ts": `export const part = "one";`,
      "src/plugin.ts": recorder("lazy", {
        body: `const { part } = yield* Effect.promise(() => import("./part"));\n    void part;`,
      }),
    });
    const { events, run, watch } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await watch();
    for (const round of [1, 2, 3]) {
      // oxlint-disable-next-line no-await-in-loop -- one batch per rewrite, on purpose.
      await writeFile(join(paths.plugins, "lazy", "src", "part.ts"), `export const part = "one";`);
      // oxlint-disable-next-line no-await-in-loop -- same.
      await Bun.sleep(100 + round);
    }
    expect(count(events, "lazy open")).toBe(1);
    await writeFile(join(paths.plugins, "lazy", "src", "part.ts"), `export const part = "two";`);
    await eventually(() => count(events, "lazy open") === 2);
  });

  test("a closed loader refuses to watch", async () => {
    const { close, loader } = await setup();
    await close();
    const scope = await Effect.runPromise(Scope.make());
    const exit = await Effect.runPromiseExit(Scope.provide(loader.watch, scope));
    await Effect.runPromise(Scope.close(scope, Exit.void));
    expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
  });
});

/**
 * Holds the first load of a package at two points of its top-level code: before it imports
 * `./greeting`, and once it has. Later loads go through. Its plugin records the greeting it read.
 */
async function heldPackage(id: string) {
  const name = `${id}Gate`;
  const reached = { importing: Promise.withResolvers<void>(), imported: Promise.withResolvers<void>() };
  const release = { importing: Promise.withResolvers<void>(), imported: Promise.withResolvers<void>() };
  let first = true;
  Reflect.set(globalThis, name, async (point: "importing" | "imported") => {
    if (!first) return;
    if (point === "imported") first = false;
    reached[point].resolve();
    await release[point].promise;
  });
  const path = await writePackage(join(paths.plugins, id), {
    "package.json": manifest(id),
    "src/greeting.ts": `export const greeting = "A";`,
    "src/plugin.ts": recorder(id, {
      prelude: `const gate = Reflect.get(globalThis, "${name}");
await gate("importing");
const { greeting } = await import("./greeting");
await gate("imported");`,
      body: `probe.record("${id} runs " + greeting);`,
    }),
  });
  return { greeting: join(path, "src", "greeting.ts"), reached, release };
}

describe("a file written and written back while the package loads (#12)", () => {
  for (const restoredTime of [false, true]) {
    test(`reloads the package${restoredTime ? ", even when the modification time is restored" : ""}`, async () => {
      const { greeting, reached, release } = await heldPackage(restoredTime ? "abat" : "aba");
      const id = restoredTime ? "abat" : "aba";
      // A whole second, which `utimes` sets back exactly: only the ctime then tells the writes.
      const time = 1_700_000_000;
      if (restoredTime) await utimes(greeting, time, time);
      const { events, run, watch } = await setup();
      const discovering = run(loader => loader.discover);
      // Before the import: the loader fingerprinted "A". Someone writes "B", which the import reads.
      await reached.importing.promise;
      await Bun.sleep(20);
      await writeFile(greeting, `export const greeting = "B";`);
      release.importing.resolve();
      // Before the loader fingerprints it again, "A" is back (a double save, a restored file).
      await reached.imported.promise;
      await Bun.sleep(20);
      await writeFile(greeting, `export const greeting = "A";`);
      if (restoredTime) {
        await utimes(greeting, time, time);
        expect((await stat(greeting)).mtimeMs).toBe(time * 1000);
      }
      release.imported.resolve();
      await discovering;
      await run((_, manager) => manager.enableAll);
      expect(events).toContain(`${id} runs B`);
      await watch();
      await eventually(() => events.includes(`${id} runs A`));
    });
  }

  test("a plugin whose import rewrites a file it imports, with the same contents, reloads once", async () => {
    await writePackage(join(paths.plugins, "regen"), {
      "package.json": manifest("regen"),
      "src/config.ts": `export const config = 1;`,
      "src/plugin.ts": recorder("regen", {
        prelude: `import { config } from "./config";
import { writeFileSync } from "node:fs";
writeFileSync(new URL("./config.ts", import.meta.url), "export const config = 1;");
void config;`,
      }),
    });
    const { events, run, watch } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await watch();
    // The first load cannot tell this from someone's double save: it reloads, once.
    await eventually(() => count(events, "regen open") === 2);
    await Bun.sleep(800);
    expect(count(events, "regen open")).toBe(2);
  });
});

/** A plugin whose `enable` imports `./part` lazily, which does not compile. */
const lazyBroken = (id: string, body = "") =>
  writePackage(join(paths.plugins, id), {
    "package.json": manifest(id),
    "src/part.ts": `export const part = ;`,
    "src/plugin.ts": recorder(id, {
      body: `${body}
    const { part } = yield* Effect.promise(() => import("./part"));
    probe.record("${id} " + part);`,
    }),
  });

describe("a plugin whose lazy import fails in enable (#13)", () => {
  test("starts once the module it imports is fixed", async () => {
    await lazyBroken("lazy");
    const { events, run, state, watch } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    expect(await state("lazy")).toBe("failed");
    await watch();

    await writeFile(join(paths.plugins, "lazy", "src", "part.ts"), `export const part = "fixed";`);
    await eventually(() => events.includes("lazy fixed"));
    expect(await state("lazy")).toBe("enabled");
  });

  test("a module it loaded and rewrites before failing does not retry it again and again", async () => {
    const attempts = "stampAttempts";
    const { run, watch } = await setup({ retryDelay: "100 millis", watchMaxWait: "100 millis" });
    await writePackage(join(paths.plugins, "stamper"), {
      "package.json": manifest("stamper"),
      "src/stamp.ts": `export const stamp = 0;`,
      "src/part.ts": `export const part = ;`,
      "src/plugin.ts": recorder("stamper", {
        prelude: `import { stamp } from "./stamp";\nvoid stamp;`,
        body: `Reflect.set(globalThis, "${attempts}", (Reflect.get(globalThis, "${attempts}") ?? 0) + 1);
    const { writeFileSync } = yield* Effect.promise(() => import("node:fs"));
    writeFileSync(new URL("./stamp.ts", import.meta.url), "export const stamp = " + Date.now() + ";");
    const { part } = yield* Effect.promise(() => import("./part"));
    void part;`,
      }),
    });
    await run(loader => loader.discover);
    await watch();
    await run((_, manager) => manager.enableAll);
    await eventually(() => Reflect.get(globalThis, attempts) === 1);
    await Bun.sleep(3000);
    expect(Number(Reflect.get(globalThis, attempts))).toBeLessThanOrEqual(2);
  });

  test("someone's edit of a module it read retries it after the short delay, however often it failed", async () => {
    const attempts = "editAttempts";
    await writePackage(join(paths.plugins, "edited"), {
      "package.json": manifest("edited"),
      "src/mode.ts": `export const mode = "broken 0";`,
      "src/plugin.ts": recorder("edited", {
        prelude: `import { mode } from "./mode";`,
        // It counts, then waits: the count comes before the start has failed.
        body: `${counter(attempts)}
    yield* Effect.sleep(100);
    if (mode.startsWith("broken")) throw new Error(mode);`,
      }),
    });
    const { run, state, watch } = await setup({ retryDelay: "100 millis" });
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await watch();
    const mode = join(paths.plugins, "edited", "src", "mode.ts");
    // Five edits that do not fix it: the growing delay would now be 1.6 seconds.
    for (let round = 1; round <= 5; round++) {
      // oxlint-disable-next-line no-await-in-loop -- one failed attempt per edit, on purpose.
      await writeFile(mode, `export const mode = "broken ${round}";`);
      // oxlint-disable-next-line no-await-in-loop -- same.
      await eventually(() => Reflect.get(globalThis, attempts) === round + 1);
      // The upgrade that counted holds the loader's lock until it noted the failed start.
      // oxlint-disable-next-line no-await-in-loop -- same.
      await run(loader => loader.discover);
    }
    await writeFile(mode, `export const mode = "fixed";`);
    await eventually(async () => (await state("edited")) === "enabled", Date.now() + 800);
  });

  test("code its code keeps writing once it failed retries it with the growing delay", async () => {
    const imports = "cacheImports";
    await writePackage(join(paths.plugins, "caching"), {
      "package.json": manifest("caching"),
      "src/part.ts": `export const part = ;`,
      "src/plugin.ts": recorder("caching", {
        prelude: `${counter(imports)}
import { writeFileSync } from "node:fs";
setInterval(() => writeFileSync(new URL("../cache.js", import.meta.url), "export const at = " + Date.now() + ";"), 20);`,
        body: `const { part } = yield* Effect.promise(() => import("./part"));\n    void part;`,
      }),
    });
    const { run, watch } = await setup({ retryDelay: "100 millis", watchMaxWait: "100 millis" });
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await watch();
    await Bun.sleep(4000);
    // 0, 100, 200, 400, 800, 1600 ms apart: about 7 imports, not one per retry delay (about 30).
    const imported = Number(Reflect.get(globalThis, imports));
    expect(imported >= 3 && imported <= 9).toBe(true);
  });

  test("a plugin disabled by hand while the watcher waits for the lock is not upgraded", async () => {
    const imports = "waitedImports";
    await writePackage(join(paths.plugins, "waited"), {
      "package.json": manifest("waited"),
      "src/part.ts": `export const part = ;`,
      "src/plugin.ts": recorder("waited", {
        prelude: `Reflect.set(globalThis, "${imports}", (Reflect.get(globalThis, "${imports}") ?? 0) + 1);`,
        body: `const { part } = yield* Effect.promise(() => import("./part"));\n    void part;`,
      }),
    });
    // A package whose import holds the loader's lock until the test lets it go.
    const hold = Promise.withResolvers<void>();
    Reflect.set(globalThis, "holdLock", () => hold.promise);
    const slow = await pluginPackage(join(paths.tmp, "slow"), "slow", {
      prelude: `await Reflect.get(globalThis, "holdLock")();`,
    });
    const decided = Promise.withResolvers<void>();
    const { run, state, watch } = await setup(
      {},
      {
        files: bun => ({
          ...bun,
          isFile: path => {
            if (path.endsWith("note.ts")) decided.resolve();
            return bun.isFile(path);
          },
        }),
      }
    );
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    expect(await state("waited")).toBe("failed");
    await watch();
    const installing = run(loader => loader.install(slow));
    // A new code file: the watcher decides to retry, then waits for the lock.
    await writeFile(join(paths.plugins, "waited", "note.ts"), "export {};");
    await decided.promise;
    await Bun.sleep(50);
    await run((_, manager) => manager.disable("waited"));
    hold.resolve();
    await installing;
    await Bun.sleep(300);
    expect(Reflect.get(globalThis, imports)).toBe(1);
    expect(await state("waited")).toBe("disabled");
  });

  test("a plugin disabled by hand while its upgrade replaces it stays disabled", async () => {
    const imports = "replacedImports";
    await writePackage(join(paths.plugins, "replaced"), {
      "package.json": manifest("replaced"),
      "src/part.ts": `export const part = ;`,
      "src/plugin.ts": recorder("replaced", {
        prelude: `Reflect.set(globalThis, "${imports}", (Reflect.get(globalThis, "${imports}") ?? 0) + 1);`,
        body: `const { part } = yield* Effect.promise(() => import("./part"));\n    void part;`,
      }),
    });
    // Its enable holds the manager's lock for a while.
    await pluginPackage(join(paths.plugins, "busy"), "busy", { body: `yield* Effect.sleep("300 millis");` });
    const { run, state } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await run((_, manager) => manager.disable("busy"));
    expect(await state("replaced")).toBe("failed");

    const busy = run((_, manager) => manager.enable("busy"));
    const upgrading = run(loader => loader.upgrade("replaced"));
    // The new version loaded: its `replace` waits behind "busy", and the disable behind it.
    await eventually(() => Reflect.get(globalThis, imports) === 2);
    await Bun.sleep(30);
    const disabling = run((_, manager) => manager.disable("replaced"));
    await Promise.all([busy, upgrading, disabling]);
    expect(await state("replaced")).toBe("disabled");
  });

  test("an upgrade that still fails to start says so once, not that it upgraded", async () => {
    const attempts = "loggedAttempts";
    // Its enable counts, then waits: the count comes before the start has failed.
    await lazyBroken("logged", `${counter(attempts)}\n    yield* Effect.sleep(100);`);
    const { logs, run, state, watch } = await setup({ retryDelay: "50 millis" });
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await watch();
    const part = join(paths.plugins, "logged", "src", "part.ts");
    const said = (message: string) => logs.filter(log => log.message === message).length;
    for (let round = 1; round <= 3; round++) {
      // oxlint-disable-next-line no-await-in-loop -- one failed attempt per edit, on purpose.
      await writeFile(part, `export const part = ${";".repeat(round)};`);
      // oxlint-disable-next-line no-await-in-loop -- same.
      await eventually(() => Reflect.get(globalThis, attempts) === round + 1);
      // The upgrade that counted holds the loader's lock until it noted the failed start: the next
      // edit must come after that, or it lands in the baseline and retries nothing.
      // oxlint-disable-next-line no-await-in-loop -- same.
      await run(loader => loader.discover);
    }
    expect(said("plugin upgraded but did not start")).toBe(1);
    expect(said("plugin upgraded")).toBe(0);
    await writeFile(part, `export const part = "fixed";`);
    await eventually(async () => (await state("logged")) === "enabled");
    // The plugin is enabled before the loader logs the upgrade, under its lock: wait for the lock.
    await run(loader => loader.discover);
    expect(said("plugin upgraded")).toBe(1);
  });

  test("data its code keeps writing once it failed does not retry it", async () => {
    const imports = "writerImports";
    await writePackage(join(paths.plugins, "ticking"), {
      "package.json": manifest("ticking"),
      "src/part.ts": `export const part = ;`,
      "src/plugin.ts": recorder("ticking", {
        // A timer of the module's, which outlives the failed start (as would a detached fiber).
        prelude: `${counter(imports)}
import { writeFileSync } from "node:fs";
setInterval(() => {
  writeFileSync(new URL("../state.json", import.meta.url), JSON.stringify({ at: Date.now() }));
  writeFileSync(new URL("../status.txt", import.meta.url), String(Date.now()));
}, 20);`,
        body: `const { part } = yield* Effect.promise(() => import("./part"));\n    void part;`,
      }),
    });
    const { run, state, watch } = await setup({ retryDelay: "100 millis", watchMaxWait: "100 millis" });
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    expect(await state("ticking")).toBe("failed");
    await watch();
    await Bun.sleep(3000);
    expect(Reflect.get(globalThis, imports)).toBe(1);
    // A fix of its code still starts it.
    await writeFile(join(paths.plugins, "ticking", "src", "part.ts"), `export const part = "fixed";`);
    await eventually(async () => (await state("ticking")) === "enabled");
  });

  test("a start outside the loader ends the failures that were said once", async () => {
    const fails = "outsideFails";
    Reflect.set(globalThis, fails, true);
    await pluginPackage(join(paths.plugins, "outside"), "outside", {
      body: `if (Reflect.get(globalThis, "${fails}")) throw new Error("not now");`,
    });
    const { logs, run, state, watch } = await setup({ retryDelay: "50 millis" });
    const said = () => logs.filter(log => log.message === "plugin upgraded but did not start").length;
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await watch();
    await codeFile("outside", "one");
    await eventually(() => said() === 1);
    await codeFile("outside", "two");
    await Bun.sleep(300);
    expect(said()).toBe(1);
    // An admin starts it, then it fails again outside the loader: a new run of failures.
    Reflect.set(globalThis, fails, false);
    await run((_, manager) => manager.enable("outside"));
    expect(await state("outside")).toBe("enabled");
    Reflect.set(globalThis, fails, true);
    await run((_, manager) => manager.disable("outside"));
    await run((_, manager) => manager.enable("outside"));
    expect(await state("outside")).toBe("failed");
    await codeFile("outside", "three");
    await eventually(() => said() === 2);
  });

  test("an upgrade that needs a delay once decided again under the lock waits for it", async () => {
    const imports = "delayedImports";
    const fails = "delayedFails";
    Reflect.set(globalThis, fails, 0);
    const version = (n: number) =>
      recorder("delayed", {
        prelude: `${counter(imports)}\nconst VERSION = ${n};`,
        body: `if (Reflect.get(globalThis, "${fails}") === VERSION) throw new Error("not this version");`,
      });
    const plugin = join(paths.plugins, "delayed", "src", "plugin.ts");
    await writePackage(join(paths.plugins, "delayed"), {
      "package.json": manifest("delayed"),
      "src/plugin.ts": version(1),
    });
    // A package whose import holds the loader's lock until the test lets it go.
    const hold = Promise.withResolvers<void>();
    Reflect.set(globalThis, "holdDelayed", () => hold.promise);
    const slow = await pluginPackage(join(paths.tmp, "slow"), "slow", {
      prelude: `await Reflect.get(globalThis, "holdDelayed")();`,
    });
    const decided = Promise.withResolvers<void>();
    let armed = false;
    const manifestPath = join(paths.plugins, "delayed", "package.json");
    const { run, state, watch } = await setup(
      { retryDelay: "1500 millis" },
      {
        files: bun => ({
          ...bun,
          readJson: path => {
            if (armed && path === manifestPath) decided.resolve();
            return bun.readJson(path);
          },
        }),
      }
    );
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    // A version that fails to start is rolled back: the next automatic retry waits.
    Reflect.set(globalThis, fails, 2);
    await writeFile(plugin, version(2));
    await run(loader => Effect.flip(loader.upgrade("delayed")));
    expect(await state("delayed")).toBe("enabled");
    await watch();
    const installing = run(loader => loader.install(slow));
    armed = true;
    // An edit of the failed version's code, for a plugin that runs: decided without delay.
    await writeFile(plugin, version(3));
    await decided.promise;
    await Bun.sleep(30);
    // It fails to start outside the loader before the lock comes: a retry now waits.
    Reflect.set(globalThis, fails, 1);
    await run((_, manager) => manager.disable("delayed"));
    await run((_, manager) => manager.enable("delayed"));
    expect(await state("delayed")).toBe("failed");
    hold.resolve();
    await installing;
    await Bun.sleep(300);
    expect(Reflect.get(globalThis, imports)).toBe(2);
    await eventually(async () => (await state("delayed")) === "enabled", Date.now() + 4000);
    expect(Reflect.get(globalThis, imports)).toBe(3);
  });

  test("a baseline from an earlier failure does not judge a failure since", async () => {
    const imports = "genImports";
    const fails = "genFails";
    Reflect.set(globalThis, fails, true);
    await pluginPackage(join(paths.plugins, "gen"), "gen", {
      // Each import creates its own generated module; each failed start rewrites it.
      prelude: `${counter(imports)}
import { writeFileSync } from "node:fs";
const generated = new URL("../gen-" + Reflect.get(globalThis, "${imports}") + ".ts", import.meta.url);
writeFileSync(generated, "export const g = 0;");`,
      body: `if (Reflect.get(globalThis, "${fails}")) {
      writeFileSync(generated, "export const g = " + Date.now() + ";");
      throw new Error("not now");
    }`,
    });
    const { run, state, watch } = await setup({ retryDelay: "50 millis" });
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await watch();
    // The loader retries it, the start fails again: a baseline is taken after that failure.
    await codeFile("gen", "one");
    await eventually(() => Reflect.get(globalThis, imports) === 2);
    await Bun.sleep(300);
    expect(Reflect.get(globalThis, imports)).toBe(2);
    // An admin starts it, then it fails again outside the loader, rewriting its generated module.
    Reflect.set(globalThis, fails, false);
    await run((_, manager) => manager.enable("gen"));
    Reflect.set(globalThis, fails, true);
    await run((_, manager) => manager.disable("gen"));
    await run((_, manager) => manager.enable("gen"));
    expect(await state("gen")).toBe("failed");
    // That module is what this version's import created: not a fix.
    await Bun.sleep(600);
    expect(Reflect.get(globalThis, imports)).toBe(2);
  });

  test("a plugin disabled by hand is not started by a fix", async () => {
    await lazyBroken("lazy");
    const { run, state, watch } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await run((_, manager) => manager.disable("lazy"));
    await watch();

    await writeFile(join(paths.plugins, "lazy", "src", "part.ts"), `export const part = "fixed";`);
    await Bun.sleep(400);
    expect(await state("lazy")).toBe("disabled");
  });

  for (const startedBy of ["the watcher", "the host"] as const) {
    test(`a crash log its enable writes before failing does not retry it again and again, started by ${startedBy}`, async () => {
      const attempts = startedBy === "the host" ? "hostCrashAttempts" : "watcherCrashAttempts";
      const { run, state, watch } = await setup({ retryDelay: "100 millis", watchMaxWait: "100 millis" });
      if (startedBy === "the watcher") await watch();
      // Each start writes a fixed last error, then a crash log and code that differ each time, then
      // fails. The data files never count; the code file does, unless compared with the baseline.
      await lazyBroken(
        "crashy",
        `const n = (Reflect.get(globalThis, "${attempts}") ?? 0) + 1;
    Reflect.set(globalThis, "${attempts}", n);
    const { writeFileSync } = yield* Effect.promise(() => import("node:fs"));
    writeFileSync(new URL("../last-error.json", import.meta.url), '{ "error": "part" }');
    writeFileSync(new URL("../crash.txt", import.meta.url), "attempt " + n + " at " + Date.now());
    writeFileSync(new URL("../last-run.ts", import.meta.url), "export const at = " + Date.now() + ";");`
      );
      if (startedBy === "the host") {
        await run(loader => loader.discover);
        await watch();
        await run((_, manager) => manager.enableAll);
      }
      await eventually(() => Reflect.get(globalThis, attempts) === 1);
      // Past many retry delays: the host's own start is retried once (it took no baseline).
      await Bun.sleep(3000);
      expect(Number(Reflect.get(globalThis, attempts))).toBeLessThanOrEqual(startedBy === "the host" ? 2 : 1);
      // Someone's fix still starts it.
      await writeFile(join(paths.plugins, "crashy", "src", "part.ts"), `export const part = "fixed";`);
      await eventually(async () => (await state("crashy")) === "enabled");
    });
  }
});

/** Writes an empty module `src/<name>.ts` in a package of the plugins directory. */
const codeFile = (id: string, name: string) => writeFile(join(paths.plugins, id, "src", `${name}.ts`), "export {};");

/** Top-level code that counts the imports of a module in `globalThis[name]`. */
const counter = (name: string) => `Reflect.set(globalThis, "${name}", (Reflect.get(globalThis, "${name}") ?? 0) + 1);`;

describe("a failed attempt that rewrites a file of its package", () => {
  test("a new version that rewrites an existing last error before throwing is not retried each time", async () => {
    const attempts = "rewriteAttempts";
    await writePackage(join(paths.plugins, "reporter"), {
      "package.json": manifest("reporter"),
      "last-error.json": "{}",
      "src/plugin.ts": recorder("reporter"),
    });
    const { run, state, watch } = await setup({ retryDelay: "100 millis", watchMaxWait: "100 millis" });
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await watch();
    await writeFile(
      join(paths.plugins, "reporter", "src", "plugin.ts"),
      `${counter(attempts)}
import { writeFileSync } from "node:fs";
writeFileSync(new URL("../last-error.json", import.meta.url), JSON.stringify({ at: Date.now() }));
throw new Error("broken");`
    );
    await eventually(() => Reflect.get(globalThis, attempts) === 1);
    await Bun.sleep(3000);
    expect(Number(Reflect.get(globalThis, attempts))).toBeLessThanOrEqual(2);
    expect(await state("reporter")).toBe("enabled");
  });
});

describe("an upgrade after which the previous version did not restart", () => {
  test("is retried a bounded number of times, then starts once its code is fixed", async () => {
    const imports = "fragileImports";
    const fails = "fragileFails";
    Reflect.set(globalThis, fails, false);
    const version = (label: string) =>
      recorder("fragile", {
        prelude: `${counter(imports)}
import { writeFileSync } from "node:fs";
import { stamp } from "./stamp";
void stamp;
const label = "${label}";`,
        // Each failed start rewrites a module the version loaded.
        body: `if (Reflect.get(globalThis, "${fails}")) {
      writeFileSync(new URL("./stamp.ts", import.meta.url), "export const stamp = " + Date.now() + ";");
      throw new Error("cannot start");
    }
    probe.record("fragile runs " + label);`,
      });
    const plugin = join(paths.plugins, "fragile", "src", "plugin.ts");
    await writePackage(join(paths.plugins, "fragile"), {
      "package.json": manifest("fragile"),
      "src/stamp.ts": "export const stamp = 0;",
      "src/plugin.ts": version("one"),
    });
    const { events, run, state, watch } = await setup({ retryDelay: "100 millis", watchMaxWait: "100 millis" });
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await watch();
    Reflect.set(globalThis, fails, true);
    await writeFile(plugin, version("two"));
    await eventually(async () =>
      (await run(loader => loader.failures)).some(
        ({ error }) => error instanceof ReplaceFailed && !error.restored && error.current === "previous"
      )
    );
    expect(await state("fragile")).toBe("failed");
    await Bun.sleep(2500);
    // The first load, the failed upgrade, and at most one retry of it.
    expect(Number(Reflect.get(globalThis, imports))).toBeLessThanOrEqual(3);
    Reflect.set(globalThis, fails, false);
    await writeFile(plugin, version("three"));
    await eventually(() => events.includes("fragile runs three"));
  });
});

describe("data a running version keeps writing after a failed upgrade", () => {
  for (const breaks of ["its import", "its enable"] as const) {
    test(`retries nothing when the new version breaks in ${breaks}`, async () => {
      const imports = breaks === "its import" ? "dataImportImports" : "dataEnableImports";
      const v1 = recorder("busy", {
        prelude: `${counter(imports)}
import { writeFileSync } from "node:fs";
setInterval(() => writeFileSync(new URL("../state.json", import.meta.url), JSON.stringify({ at: Date.now() })), 50);`,
      });
      await writePackage(join(paths.plugins, "busy"), {
        "package.json": manifest("busy"),
        "state.json": "{}",
        "src/plugin.ts": v1,
      });
      const { events, run, state, watch } = await setup({ retryDelay: "100 millis", watchMaxWait: "100 millis" });
      await run(loader => loader.discover);
      await run((_, manager) => manager.enableAll);
      await watch();
      const plugin = join(paths.plugins, "busy", "src", "plugin.ts");
      await writeFile(
        plugin,
        breaks === "its import"
          ? `${counter(imports)}\nthrow new Error("broken");`
          : recorder("busy", { prelude: counter(imports), body: `throw new Error("cannot start");` })
      );
      await eventually(async () => (await run(loader => loader.failures)).length === 1);
      await Bun.sleep(3000);
      expect(Reflect.get(globalThis, imports)).toBe(2);
      // The previous version kept running: started once, or, when the new version's enable failed,
      // stopped for it and started again once (v1, v2, then v1 open).
      expect(await state("busy")).toBe("enabled");
      expect(count(events, "busy open")).toBe(breaks === "its import" ? 1 : 3);
    });
  }
});

describe("what does not retry a plugin that failed to start (#13)", () => {
  test("a failure the manager retries itself, such as another host's migrations", async () => {
    const imports = "lockedImports";
    const locked: PluginMigratorShape = {
      migrate: ({ pluginId }) => Effect.fail(new MigrationLocked({ pluginId, waited: Duration.millis(10) })),
    };
    await writePackage(join(paths.plugins, "notes"), {
      "package.json": manifest("notes"),
      "src/plugin.ts": migrating("started", join(paths.tmp, "migrations"), counter(imports)),
    });
    const { run, state, watch } = await setup({}, { migrator: locked });
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    expect(await run((_, manager) => manager.status("notes"))).toMatchObject({ failure: { reason: "locked" } });
    await watch();
    await writeFile(join(paths.plugins, "notes", "extra.ts"), "export {};");
    await Bun.sleep(400);
    expect(Reflect.get(globalThis, imports)).toBe(1);
    expect(await state("notes")).toBe("failed");
  });

  test("a code file its import created", async () => {
    const imports = "generatedImports";
    await writePackage(join(paths.plugins, "generator"), {
      "package.json": manifest("generator"),
      "src/part.ts": `export const part = ;`,
      "src/plugin.ts": recorder("generator", {
        prelude: `${counter(imports)}
import { writeFileSync } from "node:fs";
writeFileSync(new URL("../generated.ts", import.meta.url), "export {};");`,
        body: `const { part } = yield* Effect.promise(() => import("./part"));\n    void part;`,
      }),
    });
    const { run, watch } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await watch();
    // Started by the host, so compared with what the import left.
    await writeFile(join(paths.plugins, "generator", "generated.ts"), "export {};");
    await Bun.sleep(400);
    expect(Reflect.get(globalThis, imports)).toBe(1);
  });

  test("a file a failed upgrade recorded, which worthRetrying judges alone", async () => {
    const imports = "markedImports";
    await writePackage(join(paths.plugins, "marked"), {
      "package.json": manifest("marked"),
      "src/part.ts": `export const part = ;`,
      "src/plugin.ts": recorder("marked", {
        prelude: `${counter(imports)}
import { existsSync } from "node:fs";
if (existsSync(new URL("../broken.ts", import.meta.url))) throw new Error("marked broken");`,
        body: `const { part } = yield* Effect.promise(() => import("./part"));\n    void part;`,
      }),
    });
    const { run, watch } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await watch();
    // A new file retries it, and that upgrade fails to load.
    await writeFile(join(paths.plugins, "marked", "broken.ts"), "export {};");
    await eventually(async () => (await run(loader => loader.failures)).length === 1);
    expect(Reflect.get(globalThis, imports)).toBe(2);
    // Written again as the failed upgrade read it: nothing to retry.
    await writeFile(join(paths.plugins, "marked", "broken.ts"), "export {};");
    await Bun.sleep(400);
    expect(Reflect.get(globalThis, imports)).toBe(2);
  });
});

import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { mkdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { FileSystemError } from "@neotamia/ntplatform-core/discovery";
import { Effect } from "effect";
import {
  eventually,
  greeterSource,
  manifest,
  paths,
  pluginPackage,
  recorder,
  setup,
  useTemporaryDirectory,
  writeGreeter,
  writeListener,
  writePackage,
} from "./support/plugins";

useTemporaryDirectory();

const count = (events: readonly string[], event: string) => events.filter(each => each === event).length;

describe("watcher", () => {
  test("forgets the failure of a scope it can read again", async () => {
    const scope = join(paths.plugins, "@open");
    await pluginPackage(join(scope, "scoped"));
    const locked = new Set([scope]);
    const { run, watch } = await setup(
      {},
      {
        files: bun => ({
          ...bun,
          readDirectory: path =>
            locked.has(path) ? Effect.fail(new FileSystemError({ path, cause: "EACCES" })) : bun.readDirectory(path),
        }),
      }
    );
    await watch();
    await writeFile(join(paths.plugins, "README.md"), "first");
    await eventually(async () => (await run(loader => loader.failures)).length === 1);
    locked.delete(scope);
    await writeFile(join(paths.plugins, "README.md"), "second");
    await eventually(async () => (await run(loader => loader.failures)).length === 0);
  });

  test("installs, upgrades and uninstalls the packages of the directory as they change", async () => {
    const { events, state, watch } = await setup();
    await watch();

    await writeGreeter("hello");
    await eventually(async () => (await state("greeter")) === "enabled");
    await writeListener();
    await eventually(() => events.includes("listener heard hello"));
    await writeGreeter("salut");
    await eventually(() => events.includes("listener heard salut"));

    await rm(join(paths.plugins, "greeter"), { recursive: true });
    await eventually(async () => (await state("greeter")) === "absent");
    expect(events.at(-1)).toBe("greeter close salut");
    expect(await state("listener")).toBe("waiting");
  });

  test("ignores what a plugin writes next to its code", async () => {
    await pluginPackage(join(paths.plugins, "writer"), "writer", {
      body: `
        const { writeFileSync, mkdirSync } = yield* Effect.promise(() => import("node:fs"));
        const root = new URL("..", import.meta.url).pathname;
        mkdirSync(root + "node_modules/.cache", { recursive: true });
        mkdirSync(root + ".state", { recursive: true });
        yield* Effect.forkScoped(Effect.forever(Effect.andThen(Effect.sync(() => {
          writeFileSync(root + "data.json", String(Date.now()));
          writeFileSync(root + "node_modules/.cache/entry", "x");
          writeFileSync(root + ".state/entry", "x");
        }), Effect.sleep("10 millis"))));`,
    });
    // Batches every 100 ms at most, while the plugin writes every 10 ms.
    const { events, logs, run, watch } = await setup({ watchMaxWait: "100 millis" });
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await watch();
    await Bun.sleep(500);
    expect(logs.filter(log => log.message === "plugin watcher batch failed")).toEqual([]);
    expect(events).toEqual(["writer open"]);
  });

  test("a continuous stream of changes does not hold the others back forever", async () => {
    const noise = join(paths.plugins, "noise");
    await writePackage(noise, { "package.json": JSON.stringify({ name: "noise" }) });
    const { state, watch } = await setup({ watchDebounce: "250 millis", watchMaxWait: "300 millis" });
    await watch();
    // A change every 10 ms: the debounce period alone would never end.
    const writer = setInterval(() => writeFileSync(join(noise, "file.txt"), String(Date.now())), 10);
    try {
      await pluginPackage(join(paths.plugins, "patient"));
      await eventually(async () => (await state("patient")) === "enabled", Date.now() + 2000);
    } finally {
      clearInterval(writer);
    }
  });

  test("a change in a scoped package restarts that package only", async () => {
    await pluginPackage(join(paths.plugins, "@acme", "first"));
    await pluginPackage(join(paths.plugins, "@acme", "second"));
    const { events, run, watch } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await watch();

    await pluginPackage(join(paths.plugins, "@acme", "first"), "first", { prelude: "// version 2" });
    await eventually(() => count(events, "first open") === 2);
    await Bun.sleep(100);
    expect(count(events, "second open")).toBe(1);
  });

  test("a package it adds while the host stops is registered, not started", async () => {
    const { run, state, watch } = await setup();
    await watch();
    await run((_, manager) => manager.disableAll);
    await pluginPackage(join(paths.plugins, "late"));
    await eventually(async () => (await state("late")) !== "absent");
    await Bun.sleep(200);
    expect(await state("late")).toBe("registered");
    // The host's own start brings it up.
    await run((_, manager) => manager.enableAll);
    expect(await state("late")).toBe("enabled");
  });

  test("enables the packages it adds, and nothing else", async () => {
    await pluginPackage(join(paths.plugins, "kept"));
    const { run, state, watch } = await setup();
    await run(loader => loader.discover);
    await watch();

    await pluginPackage(join(paths.plugins, "added"));
    await eventually(async () => (await state("added")) === "enabled");
    expect(await state("kept")).toBe("registered");
  });

  test("survives the removal of the watched directory and uninstalls its packages", async () => {
    const { logs, state, watch } = await setup();
    await watch();
    await pluginPackage(join(paths.plugins, "doomed"));
    await eventually(async () => (await state("doomed")) === "enabled");

    await rm(paths.plugins, { recursive: true });
    await eventually(async () => (await state("doomed")) === "absent");
    await eventually(() => logs.some(log => log.message === "plugin watcher stopped"));
  });

  test("does not restart a package that was installed by hand just before", async () => {
    const { events, run, watch } = await setup({ watchDebounce: "150 millis" });
    await watch();
    const path = await pluginPackage(join(paths.plugins, "manual"));
    // Past the margin a file's timestamp may lag the clock by: written before the install, not during.
    await Bun.sleep(50);
    await run(loader => loader.install(path));
    await Bun.sleep(400);
    expect(events).toEqual(["manual open"]);
  });

  test("leaves alone a package installed from a nested path", async () => {
    const path = await pluginPackage(join(paths.plugins, "group", "nested"));
    const { run, state, watch } = await setup();
    await watch();
    await run(loader => loader.install(path));

    await pluginPackage(join(paths.plugins, "unrelated"));
    await eventually(async () => (await state("unrelated")) === "enabled");
    expect(await state("nested")).toBe("enabled");
  });

  test("keeps the running version while a manifest is invalid, then upgrades", async () => {
    const { events, run, state, watch } = await setup();
    await writeGreeter("hello");
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await watch();

    await writeFile(join(paths.plugins, "greeter", "package.json"), "{ not json");
    await eventually(async () => (await run(loader => loader.failures)).length === 1);
    expect(await state("greeter")).toBe("enabled");

    await writeGreeter("fixed");
    await eventually(() => events.includes("greeter open fixed"));
    expect(await run(loader => loader.failures)).toEqual([]);
  });

  test("replaces a package whose manifest now declares another id", async () => {
    await pluginPackage(join(paths.plugins, "box"), "before");
    const { state, run, watch } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await watch();

    await writePackage(join(paths.plugins, "box"), { "package.json": manifest("after") });
    await pluginPackage(join(paths.plugins, "box"), "after");
    await eventually(async () => (await state("after")) === "enabled");
    expect(await state("before")).toBe("absent");
  });

  test("loads the new release when a symbolic link is switched", async () => {
    const releases = join(paths.tmp, "releases");
    await writeGreeter("unused");
    await rename(join(paths.plugins, "greeter"), join(releases, "v1")).catch(async () => {
      await mkdir(releases, { recursive: true });
      await rename(join(paths.plugins, "greeter"), join(releases, "v1"));
    });
    await writeGreeter("second");
    await rename(join(paths.plugins, "greeter"), join(releases, "v2"));
    await writePackage(join(releases, "v1"), { "src/greeting.ts": `export const greeting = "first";` });
    await symlink(join(releases, "v1"), join(paths.plugins, "greeter"));

    const { events, run, watch } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await watch();
    expect(events).toEqual(["greeter open first"]);

    await symlink(join(releases, "v2"), join(paths.plugins, "greeter.next"));
    await rename(join(paths.plugins, "greeter.next"), join(paths.plugins, "greeter"));
    await eventually(() => events.includes("greeter open second"));
    expect((await run(loader => loader.packages))[0]?.root).toBe(join(releases, "v2"));
  });
});

describe("watcher retries", () => {
  test("retries a failed upgrade once the file it was missing appears", async () => {
    await writeGreeter("hello");
    const { events, run, watch } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await watch();

    await writeFile(
      join(paths.plugins, "greeter", "src", "plugin.ts"),
      greeterSource().replace('from "./greeting"', 'from "./extra"')
    );
    await eventually(async () =>
      (await run(loader => loader.failures)).some(({ error }) => error.name === "ImportFailed")
    );
    await writeFile(join(paths.plugins, "greeter", "src", "extra.ts"), `export const greeting = "extra";`);
    await eventually(() => events.includes("greeter open extra"));
    expect(await run(loader => loader.failures)).toEqual([]);
  });

  test("installs a package once the entry its manifest points to is written", async () => {
    const { run, state, watch } = await setup();
    await watch();
    await writePackage(join(paths.plugins, "early"), { "package.json": manifest("early") });
    await eventually(async () => (await run(loader => loader.failures)).length === 1);
    await pluginPackage(join(paths.plugins, "early"));
    await eventually(async () => (await state("early")) === "enabled");
  });

  test("does not retry a failed package because of a file it writes itself", async () => {
    const counter = "noisyAttempts";
    const { watch } = await setup({ watchMaxWait: "100 millis" });
    await watch();
    await writePackage(join(paths.plugins, "noisy"), {
      "package.json": manifest("noisy"),
      "src/plugin.ts": `
        import { writeFileSync } from "node:fs";
        Reflect.set(globalThis, "${counter}", (Reflect.get(globalThis, "${counter}") ?? 0) + 1);
        writeFileSync(new URL("../log.txt", import.meta.url), String(Date.now()));
        throw new Error("not today");`,
    });
    // The log is the package's own output: the import never read it, so it retries nothing.
    await eventually(() => Number(Reflect.get(globalThis, counter)) >= 1);
    await Bun.sleep(400);
    const settled = Reflect.get(globalThis, counter);
    await Bun.sleep(500);
    expect(Reflect.get(globalThis, counter)).toBe(settled);
    expect(settled).toBeLessThanOrEqual(2);
  });

  test("reloads a file rewritten while the package was being loaded", async () => {
    await writeGreeter("first");
    const { events, run, watch } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await watch();

    // The new version takes a while to load, and its greeting changes during that time.
    const flag = "greeterLoading";
    await writePackage(join(paths.plugins, "greeter"), {
      "src/greeting.ts": `export const greeting = "second";`,
      "src/plugin.ts": `Reflect.set(globalThis, "${flag}", true);\nawait Bun.sleep(150);\n${greeterSource()}`,
    });
    await eventually(() => Reflect.get(globalThis, flag) === true);
    await writeFile(join(paths.plugins, "greeter", "src", "greeting.ts"), `export const greeting = "third";`);
    await eventually(() => events.includes("greeter open third"));
  });

  test("reloads a module the plugin imported after it was loaded", async () => {
    await writePackage(join(paths.plugins, "lazy"), {
      "package.json": manifest("lazy"),
      "src/part.ts": `export const part = "one";`,
      "src/plugin.ts": recorder("lazy", {
        body: `const { part } = yield* Effect.promise(() => import("./part"));
        probe.record("lazy " + part);`,
      }),
    });
    const { events, run, watch } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await watch();
    expect(events).toContain("lazy one");

    await writeFile(join(paths.plugins, "lazy", "src", "part.ts"), `export const part = "two";`);
    await eventually(() => events.includes("lazy two"));
  });
});

describe("watched directory", () => {
  test("follows a directory renamed onto the watched path", async () => {
    await pluginPackage(join(paths.plugins, "before"));
    const { logs, run, state, watch } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await watch();

    const next = join(paths.tmp, "plugins.next");
    await pluginPackage(join(next, "after"));
    await rename(paths.plugins, join(paths.tmp, "plugins.old"));
    await rename(next, paths.plugins);
    await eventually(async () => (await state("after")) === "enabled");
    expect(await state("before")).toBe("absent");
    expect(logs.some(log => log.message === "plugin watcher armed again")).toBe(true);

    // The new directory is the one watched now.
    await pluginPackage(join(paths.plugins, "later"));
    await eventually(async () => (await state("later")) === "enabled");
  });

  test("watches for a directory missing when it starts, and installs its packages once it appears", async () => {
    await rm(paths.plugins, { recursive: true });
    const { logs, state, watch } = await setup();
    await watch();
    expect(logs.some(log => log.message === "plugin directory missing, watching for it")).toBe(true);
    await mkdir(paths.plugins);
    await pluginPackage(join(paths.plugins, "late"));
    await eventually(async () => (await state("late")) === "enabled");
    expect(logs.map(log => log.message)).toContain("plugin watcher armed");
    expect(logs.map(log => log.message)).not.toContain("plugin watcher armed again");
  });

  test("reports once a system watch it cannot set, and watches once it can", async () => {
    await rm(paths.plugins, { recursive: true });
    const refused = { now: true };
    const { logs, state, watch } = await setup(
      {},
      {
        files: shape => ({
          ...shape,
          watch: (directory, listener) =>
            refused.now
              ? Effect.fail(new FileSystemError({ path: directory, cause: new Error("ENOSPC") }))
              : shape.watch(directory, listener),
        }),
      }
    );
    await watch();
    await mkdir(paths.plugins);
    // Several checks fail to set it; the failure is reported once.
    await Bun.sleep(300);
    expect(logs.filter(log => log.message === "plugin watcher could not be set")).toHaveLength(1);
    refused.now = false;
    await pluginPackage(join(paths.plugins, "late"));
    await eventually(async () => (await state("late")) === "enabled");
  });

  test("watches a removed directory again once it is created again", async () => {
    const { state, watch } = await setup();
    await watch();
    await rm(paths.plugins, { recursive: true });
    await Bun.sleep(150);
    await mkdir(paths.plugins);
    await Bun.sleep(150);
    await pluginPackage(join(paths.plugins, "reborn"));
    await eventually(async () => (await state("reborn")) === "enabled");
  });
});

describe("watcher reports", () => {
  test("forgets the failure of a package that was removed", async () => {
    const { run, watch } = await setup();
    await watch();
    await writePackage(join(paths.plugins, "broken"), { "package.json": "{ not json" });
    await eventually(async () => (await run(loader => loader.failures)).length === 1);
    await rm(join(paths.plugins, "broken"), { recursive: true });
    await eventually(async () => (await run(loader => loader.failures)).length === 0);
  });

  test("an install that the watcher beat to it is not reported as a failure", async () => {
    const { run, state, watch } = await setup();
    await watch();
    const path = await pluginPackage(join(paths.plugins, "raced"));
    await eventually(async () => (await state("raced")) === "enabled");
    expect(await run(loader => Effect.flip(loader.install(path)))).toMatchObject({ _tag: "DuplicatePlugin" });
    expect(await run(loader => loader.failures)).toEqual([]);
  });

  test("reports a directory without package.json once, and ignores files at the root", async () => {
    const { logs, watch } = await setup();
    await watch();
    await writeFile(join(paths.plugins, "README.md"), "# Plugins");
    await writeFile(join(paths.plugins, "@notes.txt"), "notes");
    const stray = join(paths.plugins, "stray");
    await mkdir(stray);
    for (const round of [1, 2, 3]) {
      // oxlint-disable-next-line no-await-in-loop -- one batch per write, on purpose.
      await writeFile(join(stray, "notes.txt"), String(round));
      // oxlint-disable-next-line no-await-in-loop -- same.
      await Bun.sleep(80);
    }
    const reported = logs.filter(log => log.message === "plugin not loaded").map(log => log.data?.["path"]);
    expect(reported).toEqual([stray]);
  });

  test("does not fingerprint the package's dependencies", async () => {
    const fingerprinted: string[] = [];
    const path = join(paths.plugins, "deps");
    await writePackage(path, {
      "package.json": manifest("deps"),
      "node_modules/helper/package.json": JSON.stringify({ name: "helper", main: "index.js" }),
      "node_modules/helper/index.js": "export const help = 1;",
      "src/plugin.ts": recorder("deps", { prelude: `import { help } from "helper";\nvoid help;` }),
    });
    const { run } = await setup(
      {},
      {
        files: bun => ({
          ...bun,
          fingerprint: file => {
            fingerprinted.push(file);
            return bun.fingerprint(file);
          },
        }),
      }
    );
    await run(loader => loader.discover);
    expect(fingerprinted).toContain(join(path, "src", "plugin.ts"));
    expect(fingerprinted.filter(file => file.includes(`${sep}node_modules${sep}`))).toEqual([]);
  });

  test("a plugin refused for a subject contests it only while its package stays as it was", async () => {
    // A failed package is tried again when its package.json changes: each version bumps it.
    let version = 0;
    const claimant = (id: string, subjects: string) =>
      writePackage(join(paths.plugins, id), {
        "package.json": JSON.stringify({ ...JSON.parse(manifest(id)), version: `1.0.${version++}` }),
        "src/plugin.ts": recorder(id, { fields: `subjects: ${subjects},` }),
      });
    await claimant("notes", '["Note"]');
    await claimant("thief", '["Note"]');
    const { run, state, watch } = await setup();
    await run(loader => loader.discover);
    await watch();
    const contested = () => run((_, manager) => manager.contestedSubjects).then(set => [...set]);
    // No record of an owner: `notes` registered first (code point order), `thief` was refused.
    expect(await state("thief")).toBe("absent");
    expect(await contested()).toEqual(["Note"]);
    // Fixed: it no longer claims `Note`, registers, and nothing is contested any more.
    await claimant("thief", "[]");
    await eventually(async () => (await state("thief")) !== "absent");
    expect(await contested()).toEqual([]);
    // Removed, then back claiming `Note`: refused again; removed again, its claim goes with it.
    await rm(join(paths.plugins, "thief"), { recursive: true });
    await eventually(async () => (await state("thief")) === "absent");
    await claimant("thief", '["Note"]');
    await eventually(async () => (await contested()).length === 1);
    await rm(join(paths.plugins, "thief"), { recursive: true });
    await eventually(async () => (await contested()).length === 0);
    expect(await state("notes")).toBe("registered");
  });
});

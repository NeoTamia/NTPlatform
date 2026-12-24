import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { mkdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  eventually,
  manifest,
  paths,
  pluginPackage,
  setup,
  useTemporaryDirectory,
  writeGreeter,
  writeListener,
  writePackage,
} from "./support/plugins";

useTemporaryDirectory();

const count = (events: readonly string[], event: string) => events.filter(each => each === event).length;

describe("watcher", () => {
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

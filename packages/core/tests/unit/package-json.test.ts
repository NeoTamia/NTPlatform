/**
 * A plugin that rewrites its own `package.json` with the same contents (#22), and what a time-only
 * change of it (`touch`) still reloads.
 */
import { describe, expect, test } from "bun:test";
import { readFile, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { eventually, manifest, paths, recorder, setup, useTemporaryDirectory, writePackage } from "./support/plugins";

useTemporaryDirectory();

/** Top-level code that counts the imports of a module in `globalThis[name]`. */
const counter = (name: string) => `Reflect.set(globalThis, "${name}", (Reflect.get(globalThis, "${name}") ?? 0) + 1);`;
const imports = (name: string) => Number(Reflect.get(globalThis, name) ?? 0);

/** Code that writes the package's `package.json` back with the bytes it holds. */
const rewrite = `writeFileSync(new URL("../package.json", import.meta.url), readFileSync(new URL("../package.json", import.meta.url)))`;
const fs = `import { readFileSync, writeFileSync } from "node:fs";`;
/** Code that writes a new stamp in the package's `package.json`. */
const stamp = `writeFileSync(new URL("../package.json", import.meta.url), JSON.stringify({ ...JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")), stamp: performance.now() }))`;

/** Moves the times of a file one second ahead, as `touch` would, without changing its contents. */
const touch = async (file: string) => {
  const later = new Date(Date.now() + 1000);
  await utimes(file, later, later);
};

/** A package of the plugins directory, installed by the watcher, whose plugin module is `source`. */
async function watched(
  id: string,
  source: string,
  { files = {}, ...options }: Parameters<typeof setup>[0] & { readonly files?: Readonly<Record<string, string>> } = {}
) {
  const harness = await setup({ retryDelay: "50 millis", watchMaxWait: "100 millis", ...options });
  await harness.watch();
  await writePackage(join(paths.plugins, id), { "package.json": manifest(id), "src/plugin.ts": source, ...files });
  return { ...harness, packageJson: join(paths.plugins, id, "package.json") };
}

describe("a plugin that rewrites its package.json with the same contents (#22)", () => {
  const cases = [
    { where: "at import time", id: "toplevel", prelude: `${rewrite};`, body: "" },
    { where: "in enable", id: "inenable", prelude: "", body: `${rewrite};` },
    {
      where: "from a timer",
      id: "timer",
      prelude: `setInterval(() => ${rewrite}, 30);`,
      body: "",
    },
  ];
  for (const { where, id, prelude, body } of cases) {
    test(`${where} is not reloaded again and again`, async () => {
      const name = `${id}PackageImports`;
      const { state } = await watched(id, recorder(id, { prelude: `${counter(name)}\n${fs}\n${prelude}`, body }));
      await eventually(async () => (await state(id)) === "enabled");
      await Bun.sleep(3000);
      // The first import cannot tell its own rewrite from someone's double save: it reloads once.
      expect(imports(name)).toBeLessThanOrEqual(2);
      expect(await state(id)).toBe("enabled");
    });
  }

  test("that failed to start, from a timer, is not retried again and again", async () => {
    const name = "failedStartPackageImports";
    const { state } = await watched(
      "failstart",
      recorder("failstart", {
        prelude: `${counter(name)}\n${fs}\nsetInterval(() => ${rewrite}, 30);`,
        body: `yield* Effect.fail(new Error("broken"));`,
      })
    );
    await eventually(async () => (await state("failstart")) === "failed");
    await Bun.sleep(3000);
    expect(imports(name)).toBeLessThanOrEqual(2);
  });

  test("from a timer, while a failed upgrade of it waits, does not retry the upgrade again and again", async () => {
    const name = "failedUpgradePackageImports";
    const { run, state } = await watched(
      "keeper",
      recorder("keeper", { prelude: `${fs}\nsetInterval(() => ${rewrite}, 30);` })
    );
    await eventually(async () => (await state("keeper")) === "enabled");
    await writeFile(join(paths.plugins, "keeper", "src", "plugin.ts"), `${counter(name)}\nthrow new Error("broken");`);
    await eventually(async () => (await run(loader => loader.failures)).length === 1);
    await Bun.sleep(3000);
    expect(imports(name)).toBeLessThanOrEqual(2);
    expect(await state("keeper")).toBe("enabled");
  });

  test("that fails to load, at import time, is not retried again and again, and touch still retries it", async () => {
    const name = "failedLoadPackageImports";
    const { packageJson, run } = await watched(
      "failload",
      `${counter(name)}\n${fs}\n${rewrite};\nthrow new Error("broken");`
    );
    await eventually(async () => (await run(loader => loader.failures)).length === 1);
    await Bun.sleep(3000);
    const tried = imports(name);
    expect(tried).toBeLessThanOrEqual(2);
    await touch(packageJson);
    await eventually(() => imports(name) === tried + 1);
  });
});

describe("a time-only change of package.json", () => {
  test("does not reload a running package: upgrade does", async () => {
    const name = "touchedRunningImports";
    const { events, packageJson, run, state } = await watched(
      "touched",
      recorder("touched", { prelude: counter(name) })
    );
    await eventually(async () => (await state("touched")) === "enabled");
    await Bun.sleep(300);
    expect(imports(name)).toBe(1);

    await touch(packageJson);
    await Bun.sleep(1000);
    expect(imports(name)).toBe(1);

    await run(loader => loader.upgrade("touched"));
    expect(imports(name)).toBe(2);
    expect(events.filter(event => event === "touched open")).toHaveLength(2);
  });

  test("during the import, after a change the import read, reloads the package (#12)", async () => {
    const name = "importedPackageGate";
    const reached = { importing: Promise.withResolvers<void>(), imported: Promise.withResolvers<void>() };
    const release = { importing: Promise.withResolvers<void>(), imported: Promise.withResolvers<void>() };
    let first = true;
    Reflect.set(globalThis, name, async (point: "importing" | "imported") => {
      if (!first) return;
      if (point === "imported") first = false;
      reached[point].resolve();
      await release[point].promise;
    });
    const original = manifest("reader");
    const packageJson = join(paths.plugins, "reader", "package.json");
    await writePackage(join(paths.plugins, "reader"), {
      "package.json": original,
      "src/plugin.ts": recorder("reader", {
        prelude: `const gate = Reflect.get(globalThis, "${name}");
await gate("importing");
const { default: own } = await import("../package.json");
await gate("imported");`,
        body: `probe.record("reader runs " + own.version);`,
      }),
    });
    const { events, run, watch } = await setup();
    const discovering = run(loader => loader.discover);
    // The import reads version 2.0.0, which is then written back to the contents it had.
    await reached.importing.promise;
    await writeFile(packageJson, JSON.stringify({ ...JSON.parse(original), version: "2.0.0" }));
    release.importing.resolve();
    await reached.imported.promise;
    await Bun.sleep(20);
    await writeFile(packageJson, original);
    release.imported.resolve();
    await discovering;
    await run((_, manager) => manager.enableAll);
    expect(events).toContain("reader runs 2.0.0");
    await watch();
    await eventually(() => events.includes("reader runs 1.0.0"));
  });

  test("a change of its contents reloads a running package", async () => {
    const name = "bumpedImports";
    const { packageJson, run, state } = await watched("bumped", recorder("bumped", { prelude: counter(name) }));
    await eventually(async () => (await state("bumped")) === "enabled");
    const bumped = JSON.parse(await readFile(packageJson, "utf8"));
    await writeFile(packageJson, JSON.stringify({ ...bumped, version: "2.0.0" }));
    await eventually(async () => (await run(loader => loader.packages)).some(each => each.version === "2.0.0"));
    expect(imports(name)).toBe(2);
    expect(await state("bumped")).toBe("enabled");
  });
});

describe("code of a stopped version, until it is released", () => {
  test("rewriting its package.json does not retry the package that now fails to load", async () => {
    const name = "replacedPackageImports";
    const { packageJson, run, state } = await watched(
      "replaced",
      recorder("replaced", { prelude: `${fs}\nsetInterval(() => ${rewrite}, 30);` }),
      { releaseDelay: "2 seconds", files: { "src/broken.ts": `${counter(name)}\nthrow new Error("broken");` } }
    );
    await eventually(async () => (await state("replaced")) === "enabled");
    // Now another plugin, which fails to load, while the stopped version's timer keeps writing.
    await writeFile(
      packageJson,
      JSON.stringify({ name: "other", version: "1.0.0", ntplatform: { id: "other", plugin: "./src/broken.ts" } })
    );
    await eventually(async () => (await run(loader => loader.failures)).length === 1);
    await Bun.sleep(1500);
    const tried = imports(name);
    expect(tried).toBeLessThanOrEqual(2);
    // Released: a touch retries it again.
    await Bun.sleep(1000);
    await touch(packageJson);
    await eventually(() => imports(name) === tried + 1);
  });

  test("rewriting its package.json does not undo an uninstall", async () => {
    const name = "heldPackageImports";
    const { packageJson, run, state } = await watched(
      "held",
      recorder("held", { prelude: `${counter(name)}\n${fs}\nsetInterval(() => ${rewrite}, 30);` }),
      { releaseDelay: "2 seconds" }
    );
    await eventually(async () => (await state("held")) === "enabled");
    await run(loader => loader.uninstall("held"));
    await Bun.sleep(1500);
    expect(await state("held")).toBe("absent");
    expect(imports(name)).toBe(1);
    // Released: a touch brings it back.
    await Bun.sleep(1000);
    await touch(packageJson);
    await eventually(async () => (await state("held")) === "enabled");
  });
});

describe("a plugin that stamps its package.json with new contents", () => {
  test("in enable is reloaded with the growing delay, and someone's edit still reloads it at once", async () => {
    const name = "stampedImports";
    const { events, state } = await watched(
      "stamped",
      recorder("stamped", {
        prelude: `${counter(name)}\n${fs}\nimport { greeting } from "./greeting";`,
        body: `${stamp};\n    probe.record("stamped " + greeting);`,
      }),
      { retryDelay: "300 millis", files: { "src/greeting.ts": `export const greeting = "one";` } }
    );
    await eventually(async () => (await state("stamped")) === "enabled");
    // 300, 600, 1200 ms: the fourth import comes after 2.1 s.
    await Bun.sleep(1500);
    const reloaded = imports(name);
    expect(reloaded).toBeGreaterThanOrEqual(2);
    expect(reloaded).toBeLessThanOrEqual(3);
    await writeFile(join(paths.plugins, "stamped", "src", "greeting.ts"), `export const greeting = "two";`);
    await eventually(() => events.includes("stamped two"), Date.now() + 500);
  });

  test("at import time before throwing is retried with the growing delay, and someone's fix at once", async () => {
    const name = "stampedFailures";
    const { packageJson, state } = await watched(
      "stampfail",
      `${counter(name)}\n${fs}\n${stamp};\nthrow new Error("broken");`,
      {
        retryDelay: "300 millis",
        files: { "src/fixed.ts": recorder("stampfail") },
      }
    );
    await eventually(() => imports(name) >= 1);
    await Bun.sleep(1500);
    const tried = imports(name);
    expect(tried).toBeGreaterThanOrEqual(2);
    expect(tried).toBeLessThanOrEqual(3);
    // Someone points it at a module that loads: no need to wait for the next retry.
    await writeFile(packageJson, manifest("stampfail", { plugin: "./src/fixed.ts" }));
    await eventually(async () => (await state("stampfail")) === "enabled", Date.now() + 500);
  });
});

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverPluginLayers, PluginLayerError, pluginLayers } from "../../src/layers";

let root: string;

const writePackage = (dir: string, manifest: object, files: readonly string[] = []) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify(manifest));
  for (const file of files) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), "export default {};\n");
  }
};

// A plugin package that ships a dashboard layer, stored outside the host and linked into its
// node_modules like Bun's isolated linker does.
const installPlugin = (name: string, manifest: object = {}, files = ["dashboard/nuxt.config.ts"]) => {
  const store = join(root, "store", name);
  writePackage(
    store,
    { name, ntplatform: {}, exports: { "./dashboard": "./dashboard/nuxt.config.ts" }, ...manifest },
    files
  );
  mkdirSync(join(root, "host", "node_modules", name, ".."), { recursive: true });
  symlinkSync(store, join(root, "host", "node_modules", name));
  return store;
};

const writeHost = (dependencies: readonly string[]) =>
  writePackage(join(root, "host"), {
    name: "host",
    dependencies: Object.fromEntries(dependencies.map(name => [name, "1.0.0"])),
  });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ntplatform-layers-"));
});

afterEach(() => {
  rmSync(root, { force: true, recursive: true });
});

describe("plugin layer discovery", () => {
  test("finds the dashboard layers of the installed plugins, sorted by name", () => {
    const zeta = installPlugin("@acme/zeta");
    const alpha = installPlugin("alpha", { exports: { "./dashboard": { import: "./dashboard/nuxt.config.ts" } } });
    writeHost(["@acme/zeta", "alpha"]);

    expect(discoverPluginLayers({ rootDir: join(root, "host") })).toEqual([
      { name: "@acme/zeta", dir: join(zeta, "dashboard") },
      { name: "alpha", dir: join(alpha, "dashboard") },
    ]);
  });

  test("skips dependencies that are not plugins or have no dashboard", () => {
    installPlugin("not-a-plugin", { ntplatform: undefined });
    installPlugin("backend-only", { exports: { ".": "./src/index.ts" } }, []);
    writeHost(["not-a-plugin", "backend-only"]);

    expect(pluginLayers({ rootDir: join(root, "host") })).toEqual([]);
  });

  test("adds the packages of a plugins directory", () => {
    writeHost([]);
    const local = join(root, "plugins", "local");
    writePackage(local, { name: "local", ntplatform: {}, exports: { "./dashboard": "./ui/nuxt.config.ts" } }, [
      "ui/nuxt.config.ts",
    ]);
    mkdirSync(join(root, "plugins", "not-a-package"));

    expect(pluginLayers({ rootDir: join(root, "host"), pluginsDir: "../plugins" })).toEqual([join(local, "ui")]);
  });

  test("rejects a dashboard export that points at a missing file", () => {
    installPlugin("broken", {}, []);
    writeHost(["broken"]);

    expect(() => discoverPluginLayers({ rootDir: join(root, "host") })).toThrow(PluginLayerError);
  });

  test("rejects a dependency that is not installed", () => {
    writeHost(["missing"]);

    expect(() => discoverPluginLayers({ rootDir: join(root, "host") })).toThrow("missing, which is not installed");
  });

  test("rejects a missing plugins directory", () => {
    writeHost([]);

    expect(() => discoverPluginLayers({ rootDir: join(root, "host"), pluginsDir: "nowhere" })).toThrow(
      "does not exist"
    );
  });
});

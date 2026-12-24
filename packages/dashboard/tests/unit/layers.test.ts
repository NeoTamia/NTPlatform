import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverPluginLayers, PluginLayerError, pluginLayers } from "../../src/layers";

let root: string;

const writePackage = (dir: string, manifest: object | string, files: readonly string[] = []) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), typeof manifest === "string" ? manifest : JSON.stringify(manifest));
  for (const file of files) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), "export default {};\n");
  }
};

/** A plugin package with a dashboard layer, outside the host. */
const writePlugin = (dir: string, id: string, ntplatform: object = {}, files = ["dashboard/nuxt.config.ts"]) => {
  writePackage(dir, { name: `plugin-${id}`, ntplatform: { id, dashboard: "./dashboard", ...ntplatform } }, files);
  return realpathSync(dir);
};

/** Links a package into the host's node_modules, like Bun's isolated linker does. */
const install = (name: string, dir: string) => {
  mkdirSync(join(root, "host", "node_modules", name, ".."), { recursive: true });
  symlinkSync(dir, join(root, "host", "node_modules", name));
};

const writeHost = (dependencies: readonly string[]) =>
  writePackage(join(root, "host"), {
    name: "host",
    dependencies: Object.fromEntries(dependencies.map(name => [name, "1.0.0"])),
  });

const host = () => join(root, "host");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ntplatform-layers-"));
});

afterEach(() => {
  rmSync(root, { force: true, recursive: true });
});

describe("plugin layer discovery", () => {
  test("finds the dashboard layers of the installed plugins, sorted by id", () => {
    const zeta = writePlugin(join(root, "store", "zeta"), "zeta");
    const alpha = writePlugin(join(root, "store", "alpha"), "alpha");
    install("@acme/zeta", zeta);
    install("plugin-alpha", alpha);
    writeHost(["@acme/zeta", "plugin-alpha"]);

    expect(discoverPluginLayers({ rootDir: host() })).toEqual([
      { id: "alpha", name: "plugin-alpha", packageDir: alpha, dir: join(alpha, "dashboard") },
      { id: "zeta", name: "plugin-zeta", packageDir: zeta, dir: join(zeta, "dashboard") },
    ]);
  });

  test("skips dependencies that are not plugins or have no dashboard", () => {
    writePackage(join(root, "store", "lodash"), { name: "lodash" });
    writePackage(join(root, "store", "backend"), { name: "backend", ntplatform: { id: "backend", plugin: "./x.ts" } });
    install("lodash", join(root, "store", "lodash"));
    install("backend", join(root, "store", "backend"));
    writeHost(["lodash", "backend"]);

    expect(pluginLayers({ rootDir: host() })).toEqual([]);
  });

  test("adds the packages of a plugins directory, linked ones included", () => {
    writeHost([]);
    const local = writePlugin(join(root, "plugins", "local"), "local");
    const linked = writePlugin(join(root, "elsewhere", "linked"), "linked");
    symlinkSync(linked, join(root, "plugins", "linked"));
    // Not a plugin, and not even a valid package: skipped.
    writePackage(join(root, "plugins", "notes"), { description: "no name" });
    mkdirSync(join(root, "plugins", "empty"));

    expect(pluginLayers({ rootDir: host(), pluginsDir: "../plugins" })).toEqual([
      join(linked, "dashboard"),
      join(local, "dashboard"),
    ]);
  });

  test("counts a package once when it is both a dependency and in the plugins directory", () => {
    const hello = writePlugin(join(root, "plugins", "hello"), "hello");
    install("plugin-hello", hello);
    writeHost(["plugin-hello"]);

    expect(pluginLayers({ rootDir: host(), pluginsDir: "../plugins" })).toEqual([join(hello, "dashboard")]);
  });

  test("refuses two packages with the same plugin id", () => {
    writeHost([]);
    writePlugin(join(root, "plugins", "one"), "hello");
    writePlugin(join(root, "plugins", "two"), "hello");

    expect(() => discoverPluginLayers({ rootDir: host(), pluginsDir: "../plugins" })).toThrow(
      'Two packages declare the plugin "hello"'
    );
  });

  test("refuses a dashboard path the manifest schema rejects, with the package path", () => {
    writeHost([]);
    for (const ntplatform of [
      { id: "escape", dashboard: "../../outside" },
      { id: "absolute", dashboard: "/etc" },
      { id: "typo", dashbord: "./dashboard" },
      { id: "query", dashboard: "./dashboard?raw" },
      { id: "encoded", dashboard: "./%2e%2e/outside" },
      { id: "x".repeat(65), dashboard: "./dashboard" },
    ]) {
      rmSync(join(root, "plugins"), { force: true, recursive: true });
      writePackage(join(root, "plugins", "bad"), { name: "bad", ntplatform }, ["dashboard/nuxt.config.ts"]);
      expect(() => discoverPluginLayers({ rootDir: host(), pluginsDir: "../plugins" })).toThrow(
        /plugins\/bad\/package\.json has an invalid "ntplatform" field/
      );
    }
  });

  test("refuses a dashboard that a link points outside the package", () => {
    // The schema cannot see links: the real path is checked after it.
    writeHost([]);
    mkdirSync(join(root, "outside"));
    writeFileSync(join(root, "outside", "nuxt.config.ts"), "export default {};\n");
    writePlugin(join(root, "plugins", "link"), "link", {}, []);
    symlinkSync(join(root, "outside"), join(root, "plugins", "link", "dashboard"));

    expect(() => discoverPluginLayers({ rootDir: host(), pluginsDir: "../plugins" })).toThrow("outside the package");
  });

  test("refuses a dashboard that is missing or has no nuxt.config", () => {
    writeHost([]);
    writePlugin(join(root, "plugins", "missing"), "missing", {}, []);
    expect(() => discoverPluginLayers({ rootDir: host(), pluginsDir: "../plugins" })).toThrow("not a directory");

    rmSync(join(root, "plugins", "missing"), { recursive: true });
    writePlugin(join(root, "plugins", "bare"), "bare", {}, ["dashboard/app/app.vue"]);
    expect(() => discoverPluginLayers({ rootDir: host(), pluginsDir: "../plugins" })).toThrow("no nuxt.config");
  });

  test("reports an invalid manifest or invalid JSON with its path", () => {
    writeHost([]);
    writePackage(join(root, "plugins", "bad"), { name: "bad", ntplatform: {} });
    expect(() => discoverPluginLayers({ rootDir: host(), pluginsDir: "../plugins" })).toThrow(
      /plugins\/bad\/package\.json has an invalid "ntplatform" field/
    );

    rmSync(join(root, "plugins", "bad"), { recursive: true });
    writePackage(join(root, "plugins", "broken"), "{ not json");
    expect(() => discoverPluginLayers({ rootDir: host(), pluginsDir: "../plugins" })).toThrow(
      /plugins\/broken\/package\.json is not valid JSON/
    );
  });

  test("finds a dependency hoisted to a parent node_modules", () => {
    const hoisted = writePlugin(join(root, "node_modules", "plugin-hoisted"), "hoisted");
    writeHost(["plugin-hoisted"]);

    expect(pluginLayers({ rootDir: host() })).toEqual([join(hoisted, "dashboard")]);
  });

  test("reads scoped packages in the plugins directory", () => {
    writeHost([]);
    const scoped = writePlugin(join(root, "plugins", "@acme", "hello"), "hello");

    expect(pluginLayers({ rootDir: host(), pluginsDir: "../plugins" })).toEqual([join(scoped, "dashboard")]);
  });

  test("reports a broken link in the plugins directory", () => {
    writeHost([]);
    mkdirSync(join(root, "plugins"));
    symlinkSync(join(root, "gone"), join(root, "plugins", "dangling"));

    expect(() => discoverPluginLayers({ rootDir: host(), pluginsDir: "../plugins" })).toThrow(
      /plugins\/dangling is a broken link/
    );
  });

  test("refuses a dashboard plugin whose id a back-end-only package already has", () => {
    writeHost([]);
    writePlugin(join(root, "plugins", "dashboard"), "hello");
    writePackage(join(root, "plugins", "backend"), { name: "backend", ntplatform: { id: "hello", plugin: "./x.ts" } });

    expect(() => discoverPluginLayers({ rootDir: host(), pluginsDir: "../plugins" })).toThrow(
      'Two packages declare the plugin "hello"'
    );
  });

  test("rejects a dependency that is not installed", () => {
    writeHost(["missing"]);

    expect(() => discoverPluginLayers({ rootDir: host() })).toThrow("missing, which is not installed");
  });

  test("rejects a missing plugins directory", () => {
    writeHost([]);

    expect(() => discoverPluginLayers({ rootDir: host(), pluginsDir: "nowhere" })).toThrow(PluginLayerError);
  });
});

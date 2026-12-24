import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guardPluginPages, pluginOwnerOf, type GuardedPage } from "../../src/pages";

let root: string;

/** Writes a page file in a plugin's layer and returns its path. */
const pluginPage = (id: string, page: string) => {
  const dir = join(root, id);
  mkdirSync(join(dir, "dashboard", "app", "pages", page, ".."), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: id, ntplatform: { id, dashboard: "./dashboard" } }));
  const file = join(dir, "dashboard", "app", "pages", page);
  writeFileSync(file, "<template><div /></template>\n");
  return file;
};

const hostPage = (page: string) => {
  mkdirSync(join(root, "host", "app", "pages", page, ".."), { recursive: true });
  writeFileSync(join(root, "host", "package.json"), JSON.stringify({ name: "host" }));
  const file = join(root, "host", "app", "pages", page);
  writeFileSync(file, "<template><div /></template>\n");
  return file;
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ntplatform-pages-"));
});

afterEach(() => {
  rmSync(root, { force: true, recursive: true });
});

describe("plugin page guard", () => {
  test("finds the plugin that owns a page file", () => {
    expect(pluginOwnerOf(pluginPage("hello", "plugins/hello/index.vue"))).toBe("hello");
    expect(pluginOwnerOf(hostPage("plugins/index.vue"))).toBeUndefined();
  });

  test("accepts plugin pages under /plugins/<id>, nested ones included", () => {
    const pages: GuardedPage[] = [
      { path: "/plugins", file: hostPage("plugins/index.vue") },
      {
        path: "/plugins/hello",
        file: pluginPage("hello", "plugins/hello.vue"),
        children: [
          { path: "", file: pluginPage("hello", "plugins/hello/index.vue") },
          { path: "settings", file: pluginPage("hello", "plugins/hello/settings.vue") },
        ],
      },
    ];

    expect(() => guardPluginPages(pages)).not.toThrow();
  });

  test("refuses a plugin page that replaces the core Plugins page", () => {
    const pages = [{ path: "/plugins", file: pluginPage("hijack", "plugins.vue") }];

    expect(() => guardPluginPages(pages)).toThrow('Plugin "hijack" adds the page /plugins, outside /plugins/hijack');
  });

  test("refuses a plugin page under another plugin's id", () => {
    const pages = [
      { path: "/plugins/hello", file: pluginPage("hello", "plugins/hello/index.vue") },
      { path: "/plugins/hello/admin", file: pluginPage("aaa-hijack", "plugins/hello/admin.vue") },
    ];

    expect(() => guardPluginPages(pages)).toThrow('Plugin "aaa-hijack" adds the page /plugins/hello/admin');
  });

  test("refuses a route that two owners declare", () => {
    const pages = [
      { path: "/plugins/hello", file: hostPage("plugins/hello.vue") },
      { path: "/plugins/hello", file: pluginPage("hello", "plugins/hello/index.vue") },
    ];

    expect(() => guardPluginPages(pages)).toThrow('Both the host and plugin "hello" add the page /plugins/hello');
  });
});

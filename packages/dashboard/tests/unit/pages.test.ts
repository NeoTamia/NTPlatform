import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { misplacedRoutes } from "../../app/utils/routes";
import { guardPluginPages, pluginOwnerOf, type GuardedPage } from "../../src/pages";

let root: string;

const write = (path: string, content: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
  return path;
};

/** Writes a page file in a plugin's package (under its dashboard layer by default). */
const pluginPage = (id: string, page: string, base = "dashboard/app/pages") => {
  write(join(root, id, "package.json"), JSON.stringify({ name: id, ntplatform: { id, dashboard: "./dashboard" } }));
  return write(join(root, id, base, page), "<template><div /></template>\n");
};

const hostPage = (page: string) => {
  write(join(root, "host", "package.json"), JSON.stringify({ name: "host" }));
  return write(join(root, "host", "app", "pages", page), "<template><div /></template>\n");
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ntplatform-pages-"));
});

afterEach(() => {
  rmSync(root, { force: true, recursive: true });
});

describe("page owners", () => {
  test("attribute a page to the plugin whose package contains it", () => {
    expect(pluginOwnerOf(pluginPage("hello", "plugins/hello/index.vue"))).toBe("hello");
    expect(pluginOwnerOf(hostPage("plugins/index.vue"))).toBeUndefined();
  });

  test("look past a nested package.json without a plugin, and outside the dashboard directory", () => {
    const nested = pluginPage("hello", "plugins.vue");
    write(join(root, "hello", "dashboard", "package.json"), JSON.stringify({ name: "hello-dashboard" }));
    expect(pluginOwnerOf(nested)).toBe("hello");
    // A directory the layer extends (`extends: ["../extra"]`) inside the same package.
    expect(pluginOwnerOf(pluginPage("hello", "extra.vue", "extra/app/pages"))).toBe("hello");
  });
});

describe("plugin page guard", () => {
  test("accepts plugin pages under /plugins/<id>, nested ones and aliases included", () => {
    const pages: GuardedPage[] = [
      { path: "/plugins", name: "plugins", file: hostPage("plugins/index.vue") },
      {
        path: "/plugins/hello",
        name: "plugins-hello",
        alias: ["/plugins/hello/home"],
        file: pluginPage("hello", "plugins/hello.vue"),
        children: [
          { path: "", name: "plugins-hello-index", file: pluginPage("hello", "plugins/hello/index.vue") },
          { path: "settings", alias: "options", file: pluginPage("hello", "plugins/hello/settings.vue") },
        ],
      },
    ];

    expect(() => guardPluginPages(pages)).not.toThrow();
  });

  test("stamps the owner on plugin pages only", () => {
    const host: GuardedPage = { path: "/plugins", file: hostPage("plugins/index.vue") };
    const plugin: GuardedPage = { path: "/plugins/hello", file: pluginPage("hello", "plugins/hello/index.vue") };
    guardPluginPages([host, plugin]);

    expect(plugin.meta).toEqual({ ntplatformPlugin: "hello" });
    expect(host.meta).toBeUndefined();
  });

  test("refuses a plugin route outside its namespace, set by path or by alias", () => {
    const file = pluginPage("hello", "plugins/hello/index.vue");
    expect(() => guardPluginPages([{ path: "/plugins", file }])).toThrow(
      'plugin "hello" adds the route /plugins, outside /plugins/hello'
    );
    expect(() => guardPluginPages([{ path: "/settings", file }])).toThrow("adds the route /settings");
    expect(() => guardPluginPages([{ path: "/plugins/hello", alias: ["/plugins/other"], file }])).toThrow(
      "adds the route /plugins/other"
    );
    expect(() => guardPluginPages([{ path: "/plugins/hello", children: [{ path: "/escape", file }], file }])).toThrow(
      "adds the route /escape"
    );
  });

  test("refuses a host page inside a plugin namespace", () => {
    expect(() => guardPluginPages([{ path: "/plugins/hello", file: hostPage("plugins/hello/index.vue") }])).toThrow(
      "the host adds the route /plugins/hello, inside /plugins/<id>"
    );
  });

  test("refuses a plugin page under another plugin's id", () => {
    const pages = [{ path: "/plugins/hello/admin", file: pluginPage("aaa-hijack", "plugins/hello/admin.vue") }];

    expect(() => guardPluginPages(pages)).toThrow('plugin "aaa-hijack" adds the route /plugins/hello/admin');
  });

  test("refuses a route name another owner has", () => {
    const pages = [
      { path: "/plugins", name: "plugins", file: hostPage("plugins/index.vue") },
      { path: "/plugins/hello", name: "plugins", file: pluginPage("hello", "plugins/hello/index.vue") },
    ];

    expect(() => guardPluginPages(pages)).toThrow('Both the host and plugin "hello" add the route name plugins');
  });

  test("refuses a second plugin on a route another plugin owns", () => {
    const pages = [
      { path: "/plugins/hello", file: pluginPage("hello", "plugins/hello/index.vue") },
      { path: "/plugins/hello", file: pluginPage("hello-too", "plugins/hello.vue") },
    ];

    expect(() => guardPluginPages(pages)).toThrow('plugin "hello-too" adds the route /plugins/hello');
  });
});

describe("runtime route check", () => {
  test("reports routes moved into or out of a plugin namespace at runtime", () => {
    const core = { path: "/plugins", name: "plugins", meta: {} };
    const own = { path: "/plugins/hello", name: "hello", meta: { ntplatformPlugin: "hello" } };
    const escaped = { path: "/settings", name: "hello-settings", meta: { ntplatformPlugin: "hello" } };
    const alias = { path: "/plugins/other", meta: { ntplatformPlugin: "hello" }, aliasOf: own };
    const intruder = { path: "/plugins/hello/admin", name: "admin", meta: {} };

    expect(misplacedRoutes([core, own, escaped, alias, intruder]).map(route => route.name)).toEqual([
      "hello-settings",
      "hello",
      "admin",
    ]);
  });
});

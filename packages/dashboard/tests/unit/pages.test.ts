import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { enforcePluginRoutes, routeProblems, type CheckedRoute } from "../../app/utils/routes";
import { PluginLayerError } from "../../src/layers";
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

describe("page owners, bounded", () => {
  test("stop at the host's directory, for a playground host inside a plugin's repository", () => {
    write(
      join(root, "my-plugin", "package.json"),
      JSON.stringify({ name: "p", ntplatform: { id: "p", plugin: "./x.ts" } })
    );
    const page = write(join(root, "my-plugin", "playground", "app", "pages", "index.vue"), "<template />\n");

    expect(pluginOwnerOf(page)).toBe("p");
    expect(pluginOwnerOf(page, { rootDir: join(root, "my-plugin", "playground") })).toBeUndefined();
  });

  test("stop at a node_modules directory", () => {
    write(
      join(root, "outer", "package.json"),
      JSON.stringify({ name: "o", ntplatform: { id: "o", plugin: "./x.ts" } })
    );
    const page = write(join(root, "outer", "node_modules", "loose", "pages", "index.vue"), "<template />\n");

    expect(pluginOwnerOf(page)).toBeUndefined();
  });

  test("report an unreadable or invalid package.json as a layer error", () => {
    write(join(root, "broken", "package.json"), "{ nope");
    expect(() => pluginOwnerOf(write(join(root, "broken", "a.vue"), ""))).toThrow(
      /broken\/package\.json cannot be read/
    );
    write(join(root, "invalid", "package.json"), JSON.stringify({ ntplatform: { id: "Bad Id", plugin: "./x" } }));
    expect(() => pluginOwnerOf(write(join(root, "invalid", "a.vue"), ""))).toThrow(PluginLayerError);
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

  test("stamps the owner and the name on plugin pages only, naming unnamed ones", () => {
    const host: GuardedPage = { path: "/plugins", file: hostPage("plugins/index.vue") };
    const named: GuardedPage = {
      path: "/plugins/hello",
      name: "hello",
      file: pluginPage("hello", "plugins/hello.vue"),
    };
    // Nuxt leaves a parent page unnamed when it has an index child.
    const parent: GuardedPage = { path: "/plugins/hello/x", file: pluginPage("hello", "plugins/hello/x.vue") };
    guardPluginPages([host, named, parent]);

    expect(named.meta).toEqual({ ntplatformPlugin: "hello", ntplatformName: "hello" });
    expect(parent.name).toBe("ntplatform:hello:/plugins/hello/x");
    expect(parent.meta).toEqual({ ntplatformPlugin: "hello", ntplatformName: "ntplatform:hello:/plugins/hello/x" });
    expect(host.meta).toBeUndefined();
    expect(host.name).toBeUndefined();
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

/** A router double: `removeRoute` drops the record unless `stuck` lists its name. */
const router = (routes: CheckedRoute[], { stuck = [] as string[], fixed = false } = {}) => {
  const table = [...routes];
  return {
    table,
    getRoutes: () => table,
    hasRoute: (name: string | symbol) => table.some(route => route.name === name),
    ...(fixed
      ? {}
      : {
          removeRoute: (name: string | symbol) => {
            if (typeof name === "string" && stuck.includes(name)) return;
            table.splice(
              table.findIndex(route => route.name === name),
              1
            );
          },
        }),
  };
};

describe("runtime route check", () => {
  const core = { path: "/plugins", name: "plugins", meta: {} };
  const own = { path: "/plugins/hello", name: "hello", meta: { ntplatformPlugin: "hello", ntplatformName: "hello" } };

  test("reports routes moved into or out of a plugin namespace at runtime", () => {
    const escaped = { path: "/settings", name: "hello-settings", meta: { ntplatformPlugin: "hello" } };
    const alias = { path: "/plugins/other", meta: { ntplatformPlugin: "hello" }, aliasOf: own };
    const intruder = { path: "/plugins/hello/admin", name: "admin", meta: {} };

    expect(routeProblems([core, own, escaped, alias, intruder]).map(route => route.name)).toEqual([
      "hello-settings",
      "hello",
      "admin",
    ]);
  });

  test("reports a plugin route renamed at runtime", () => {
    const renamed = {
      path: "/plugins/hello",
      name: "plugins",
      meta: { ntplatformPlugin: "hello", ntplatformName: "hello" },
    };

    expect(routeProblems([renamed])).toEqual([
      { name: "plugins", renamed: true, reason: 'a route of plugin "hello" was renamed at runtime to plugins' },
    ]);
  });

  const log = { error: () => {}, warn: () => {} };
  const escaped = { path: "/plugins", name: "ntplatform:hello:/plugins/hello", meta: { ntplatformPlugin: "hello" } };

  test("removes a misplaced route, unnamed parents included through their reserved name", () => {
    const fake = router([core, own, escaped]);
    enforcePluginRoutes(fake, log);

    expect(fake.table.map(route => route.name)).toEqual(["plugins", "hello"]);
  });

  test("throws when a route stays after its removal, or was renamed at runtime", () => {
    expect(() => enforcePluginRoutes(router([escaped], { stuck: [String(escaped.name)] }), log)).toThrow(
      "could not be removed"
    );
    expect(() => enforcePluginRoutes(router([{ ...own, name: "plugins" }]), log)).toThrow("renamed at runtime");
  });

  test("only warns when the route table is static", () => {
    const warnings: string[] = [];
    const fake = router([core, escaped], { fixed: true });
    enforcePluginRoutes(fake, { error: () => {}, warn: message => warnings.push(String(message)) });

    expect(fake.table).toHaveLength(2);
    expect(warnings[0]).toContain("the route table is static");
  });
});

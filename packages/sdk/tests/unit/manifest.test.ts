import { describe, expect, test } from "bun:test";
import { declaresPlugin, decodePluginPackageSync, pluginManifestJsonSchema } from "@neotamia/ntplatform-sdk/manifest";

describe("plugin manifest", () => {
  test("accepts a back-end entry, a dashboard entry, or both", () => {
    for (const ntplatform of [
      { id: "greeter", plugin: "./src/plugin.ts" },
      { id: "greeter", dashboard: "./dashboard" },
      { id: "greeter", plugin: "./src/plugin.ts", dashboard: "./dashboard" },
    ]) {
      expect(decodePluginPackageSync({ name: "greeter", ntplatform }).ntplatform).toEqual(ntplatform);
    }
  });

  test("rejects a manifest without entry, without id, or with a bad id", () => {
    for (const ntplatform of [
      { id: "greeter" },
      { plugin: "./src/plugin.ts" },
      { id: "Bad_Id", plugin: "./x.ts" },
      [],
    ]) {
      expect(() => decodePluginPackageSync({ ntplatform })).toThrow();
    }
  });

  test("rejects paths that leave the package, and unknown keys", () => {
    for (const plugin of [
      "   ",
      "/etc/passwd",
      "../../../etc/passwd",
      "./a/../../b.ts",
      "https://evil.example/p.js",
      "C:\\p.ts",
      "%2e%2e/evil.js",
      "a\u0000b",
      "a\nb",
      "p.ts?x=1#y",
    ]) {
      expect(() => decodePluginPackageSync({ ntplatform: { id: "greeter", plugin } })).toThrow();
    }
    expect(() =>
      decodePluginPackageSync({ ntplatform: { id: "greeter", plugin: "./p.ts", dashbord: "./d" } })
    ).toThrow();
    expect(
      decodePluginPackageSync({ name: "x", scripts: {}, ntplatform: { id: "greeter", plugin: "./p.ts" } }).ntplatform.id
    ).toBe("greeter");
  });

  test("the JSON Schema keeps the id pattern and refuses unknown keys", () => {
    const schema = JSON.stringify(pluginManifestJsonSchema());
    expect(schema).toContain('"pattern"');
    expect(schema).toContain('"additionalProperties":false');
  });

  test("tells packages that declare a plugin from the others", () => {
    expect(declaresPlugin({ ntplatform: {} })).toBe(true);
    expect(declaresPlugin({ name: "lodash" })).toBe(false);
  });
});

import { describe, expect, test } from "bun:test";
import { declaresPlugin, decodePluginPackageSync } from "@neotamia/ntplatform-sdk/manifest";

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

  test("tells packages that declare a plugin from the others", () => {
    expect(declaresPlugin({ ntplatform: {} })).toBe(true);
    expect(declaresPlugin({ name: "lodash" })).toBe(false);
  });
});

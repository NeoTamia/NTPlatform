import { describe, expect, test } from "bun:test";
import { createPlatformAbility, everything, instanceOf, pluginSubject } from "@/abilities";

interface Report {
  readonly id: string;
  readonly owner: string;
}

// What a plugin writes to add its own subject to the platform's abilities.
declare module "@/abilities" {
  interface Subjects {
    TestReport: { readonly actions: "read" | "publish"; readonly instance: Report };
  }
}

const plugin = { id: "example", name: "Example", state: "enabled" };

describe("abilities", () => {
  test("grant nothing by default and everything with `manage all`", () => {
    expect(createPlatformAbility().can("read", "Plugin")).toBe(false);
    const admin = createPlatformAbility(everything);
    expect(admin.can("enable", "Plugin")).toBe(true);
    expect(admin.can("disable", pluginSubject(plugin))).toBe(true);
    expect(admin.can("publish", "TestReport")).toBe(true);
  });

  test("match rule conditions against a plugin", () => {
    const ability = createPlatformAbility([{ action: "enable", subject: "Plugin", conditions: { id: "example" } }]);
    expect(ability.can("enable", pluginSubject(plugin))).toBe(true);
    expect(ability.can("enable", pluginSubject({ ...plugin, id: "other" }))).toBe(false);
    expect(ability.can("disable", pluginSubject(plugin))).toBe(false);
  });

  test("a plugin's own subject and actions are typed and matched", () => {
    const ability = createPlatformAbility([{ action: "publish", subject: "TestReport", conditions: { owner: "ada" } }]);
    expect(ability.can("publish", instanceOf("TestReport", { id: "1", owner: "ada" }))).toBe(true);
    expect(ability.can("publish", instanceOf("TestReport", { id: "2", owner: "bob" }))).toBe(false);
    // @ts-expect-error `enable` is not an action on reports.
    expect(ability.can("enable", "TestReport")).toBe(false);
  });
});

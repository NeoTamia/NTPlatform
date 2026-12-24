import { describe, expect, test } from "bun:test";
import { createPlatformAbility, everything, instanceOf, pluginSubject, type PlatformRule } from "@/abilities";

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

  test("rules may target every subject or several, with conditions typed on their fields", () => {
    const reader = createPlatformAbility([{ action: "read", subject: "all" }]);
    expect(reader.can("read", "Plugin")).toBe(true);
    expect(reader.can("read", "TestReport")).toBe(true);
    expect(reader.can("enable", "Plugin")).toBe(false);

    const both = createPlatformAbility([{ action: "read", subject: ["Plugin", "TestReport"] }]);
    expect(both.can("read", "TestReport")).toBe(true);
    expect(both.can("read", pluginSubject(plugin))).toBe(true);

    // @ts-expect-error `publish` is not an action on plugins.
    const wrongAction: PlatformRule = { action: "publish", subject: "Plugin" };
    // @ts-expect-error `owner` is not a field of plugins.
    const wrongField: PlatformRule = { action: "read", subject: "Plugin", conditions: { owner: "ada" } };
    // @ts-expect-error `all` takes no conditions: no field is common to every subject.
    const conditionsOnAll: PlatformRule = { action: "read", subject: "all", conditions: { id: "example" } };
    // @ts-expect-error A rule needs at least one subject.
    const noSubject: PlatformRule = { action: "read", subject: [] };
    // @ts-expect-error `publish` is not an action of every listed subject.
    const notShared: PlatformRule = { action: "publish", subject: ["Plugin", "TestReport"] };
    const shared: PlatformRule = { action: "read", subject: ["Plugin", "TestReport"] };
    const listedOnce: PlatformRule = { action: ["publish"], subject: ["TestReport"] };
    const rules = [wrongAction, wrongField, conditionsOnAll, noSubject, notShared, shared, listedOnce];
    expect(rules).toHaveLength(7);
    expect(createPlatformAbility([listedOnce]).can("publish", "TestReport")).toBe(true);
  });
});

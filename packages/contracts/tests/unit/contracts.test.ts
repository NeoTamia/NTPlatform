import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { createPlatformAbility, everything, pluginSubject } from "@/abilities";
import { PluginStatusListStandard, PluginStatusSchema } from "@/plugins";

const example = { id: "example", name: "Example", state: "enabled" } as const;

describe("plugin contracts", () => {
  test("accepts a status and rejects an unknown state", () => {
    expect(Schema.is(PluginStatusSchema)(example)).toBe(true);
    expect(
      Schema.is(PluginStatusSchema)({ ...example, state: "failed", failure: { reason: "timeout", message: "slow" } })
    ).toBe(true);
    expect(
      Schema.is(PluginStatusSchema)({ ...example, state: "waiting", waitingFor: ["db"], suspendedBy: "database" })
    ).toBe(true);
    expect(Schema.is(PluginStatusSchema)({ ...example, failure: { reason: "oops", message: "" } })).toBe(false);
    expect(Schema.is(PluginStatusSchema)({ ...example, state: "running" })).toBe(false);
  });

  test("the Elysia wrapper validates with the Effect schema", async () => {
    const valid = await PluginStatusListStandard["~standard"].validate([example]);
    expect(valid).toEqual({ value: [example] });
    const invalid = await PluginStatusListStandard["~standard"].validate([{ id: 1 }]);
    expect("issues" in invalid && invalid.issues?.length).toBeGreaterThan(0);
  });
});

describe("abilities", () => {
  test("grant nothing by default and everything with `manage all`", () => {
    expect(createPlatformAbility().can("read", "Plugin")).toBe(false);
    const admin = createPlatformAbility(everything);
    expect(admin.can("enable", "Plugin")).toBe(true);
    expect(admin.can("disable", pluginSubject(example))).toBe(true);
  });

  test("match rule conditions against a plugin", () => {
    const ability = createPlatformAbility([{ action: "enable", subject: "Plugin", conditions: { id: "example" } }]);
    expect(ability.can("enable", pluginSubject(example))).toBe(true);
    expect(ability.can("enable", pluginSubject({ ...example, id: "other" }))).toBe(false);
    expect(ability.can("disable", pluginSubject(example))).toBe(false);
  });
});

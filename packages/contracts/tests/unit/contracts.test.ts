import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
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
    for (const reason of ["migration", "locked", "pending"]) {
      expect(Schema.is(PluginStatusSchema)({ ...example, state: "failed", failure: { reason, message: "" } })).toBe(
        true
      );
    }
    expect(Schema.is(PluginStatusSchema)({ ...example, state: "migrating" })).toBe(true);
    expect(Schema.is(PluginStatusSchema)({ ...example, state: "running" })).toBe(false);
  });

  test("describes the API versions a plugin mounted", () => {
    const versions = [{ version: 1, deprecated: { since: "2026-06-01T00:00:00.000Z" } }, { version: 2 }];
    expect(Schema.is(PluginStatusSchema)({ ...example, versions })).toBe(true);
    expect(Schema.is(PluginStatusSchema)({ ...example, versions: [{ version: "1" }] })).toBe(false);
  });

  test("the Elysia wrapper validates with the Effect schema", async () => {
    const valid = await PluginStatusListStandard["~standard"].validate([example]);
    expect(valid).toEqual({ value: [example] });
    const invalid = await PluginStatusListStandard["~standard"].validate([{ id: 1 }]);
    expect("issues" in invalid && invalid.issues?.length).toBeGreaterThan(0);
  });
});

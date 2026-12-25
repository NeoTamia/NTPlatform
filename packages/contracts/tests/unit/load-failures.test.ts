import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { PluginLoadFailureListStandard, PluginLoadFailureSchema } from "@/load-failures";

const refused = {
  source: "directory",
  package: "stranger",
  pluginId: "stranger",
  error: "NotAllowed",
  installed: false,
  message: 'Plugin "stranger" is not on the allowlist: its code was not run',
  since: "2026-12-01T10:00:00.000Z",
} as const;

describe("plugin load failure contracts", () => {
  test("accepts a failure, with or without a plugin id", () => {
    const is = Schema.is(PluginLoadFailureSchema);
    expect(is(refused)).toBe(true);
    const { pluginId: _, ...withoutId } = refused;
    expect(is({ ...withoutId, error: "InvalidManifest", package: "@acme/notes" })).toBe(true);
    for (const source of ["dependency", "path"]) expect(is({ ...refused, source })).toBe(true);
  });

  test("rejects an unknown error or source, a missing date or installed flag", () => {
    const is = Schema.is(PluginLoadFailureSchema);
    expect(is({ ...refused, error: "Oops" })).toBe(false);
    expect(is({ ...refused, source: "/srv/plugins" })).toBe(false);
    const { since: _, ...undated } = refused;
    expect(is(undated)).toBe(false);
    const { installed: __, ...unsaid } = refused;
    expect(is(unsaid)).toBe(false);
    expect(is({ ...refused, installed: "yes" })).toBe(false);
  });

  test("the Elysia wrapper validates with the Effect schema", async () => {
    expect(await PluginLoadFailureListStandard["~standard"].validate([refused])).toEqual({ value: [refused] });
    const invalid = await PluginLoadFailureListStandard["~standard"].validate([{ package: 1 }]);
    expect("issues" in invalid && invalid.issues?.length).toBeGreaterThan(0);
  });
});

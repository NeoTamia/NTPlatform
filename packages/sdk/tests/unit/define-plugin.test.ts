import { describe, expect, test } from "bun:test";
import { definePlugin } from "@neotamia/ntplatform-sdk";
import { Context, Effect } from "effect";

class Commands extends Context.Service<Commands, { readonly add: (name: string) => void }>()("commands") {}

describe("definePlugin", () => {
  test("fills the optional fields", () => {
    const plugin = definePlugin({ id: "example", name: "Example" });
    expect(plugin).toMatchObject({ id: "example", name: "Example", requires: [], provides: [] });
  });

  test("rejects an id that is not kebab-case", () => {
    expect(() => definePlugin({ id: "Example_Plugin", name: "Example" })).toThrow(
      'Invalid plugin id "Example_Plugin": use kebab-case'
    );
  });

  test("rejects a migrations folder that is not absolute", () => {
    expect(() => definePlugin({ id: "example", name: "Example", migrations: "./migrations" })).toThrow(
      'Invalid migrations folder "./migrations" of plugin "example": use an absolute path'
    );
  });

  test("the compiler checks requires and provides", () => {
    const checks = [
      () =>
        definePlugin({
          id: "sneaky",
          name: "Sneaky",
          // @ts-expect-error Commands is used but not listed in `requires`.
          enable: Effect.asVoid(Commands),
        }),
      () =>
        definePlugin({
          id: "liar",
          name: "Liar",
          provides: [Commands],
          // @ts-expect-error declares that it provides Commands but returns nothing.
          enable: Effect.void,
        }),
      () =>
        // @ts-expect-error a plugin that provides a service must say how in `enable`.
        definePlugin({ id: "lazy", name: "Lazy", provides: [Commands] }),
    ];
    expect(checks).toHaveLength(3);
  });
});

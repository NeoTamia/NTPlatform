import { afterEach, expect, spyOn, test } from "bun:test";
import { Plugin, definePlugin } from "@neotamia/ntplatform-sdk";
import { Data, Effect } from "effect";
import { makePluginManager } from "@/manager";

const secret = "/run/secrets/token-XYZ";

class StoreUnreachable extends Data.TaggedError("StoreUnreachable")<{ readonly token: string }> {}

const spies: { mockRestore(): void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

test("the default logger writes an error among the fields as its type only", async () => {
  const lines: string[] = [];
  spies.push(spyOn(console, "info").mockImplementation((line: string) => void lines.push(line)));
  const plugin = definePlugin({
    id: "chatty",
    name: "Chatty",
    enable: Effect.flatMap(Plugin, ({ log }) =>
      Effect.sync(() =>
        log.info("store checked", {
          error: new TypeError(secret),
          tagged: new StoreUnreachable({ token: secret }),
          nested: { attempts: [new Error(secret), 2] },
          host: "db.internal",
        })
      )
    ),
  });
  const manager = await Effect.runPromise(makePluginManager());
  await Effect.runPromise(Effect.andThen(manager.register(plugin), manager.enable("chatty")));

  const line = lines.find(text => text.includes('"store checked"'));
  expect(JSON.parse(line ?? "{}")).toMatchObject({
    plugin: "chatty",
    error: { errorType: "TypeError" },
    tagged: { errorType: "StoreUnreachable" },
    nested: { attempts: [{ errorType: "Error" }, 2] },
    host: "db.internal",
  });
  expect(lines.join("\n")).not.toContain(secret);
});

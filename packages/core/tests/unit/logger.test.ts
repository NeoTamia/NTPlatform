import { afterEach, expect, spyOn, test } from "bun:test";
import { Plugin, definePlugin } from "@neotamia/ntplatform-sdk";
import { Cause, Data, Effect, Exit, Option } from "effect";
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

/** The line the default logger writes for `fields`, logged by a plugin, and every line written. */
async function logged(fields: Readonly<Record<string, unknown>>) {
  const lines: string[] = [];
  spies.push(spyOn(console, "info").mockImplementation((line: string) => void lines.push(line)));
  const plugin = definePlugin({
    id: "chatty",
    name: "Chatty",
    enable: Effect.flatMap(Plugin, ({ log }) => Effect.sync(() => log.info("fields", fields))),
  });
  const manager = await Effect.runPromise(makePluginManager());
  await Effect.runPromise(Effect.andThen(manager.register(plugin), manager.enable("chatty")));
  const line = lines.find(text => text.includes('"fields"')) ?? "{}";
  return { line: JSON.parse(line) as Record<string, unknown>, all: lines.join("\n") };
}

test("walks an object or an array each time it is shared, and marks a cycle", async () => {
  const context = { cause: new StoreUnreachable({ token: secret }) };
  const list = [new StoreUnreachable({ token: secret })];
  const cycle: Record<string, unknown> = { name: "loop" };
  cycle["self"] = cycle;
  const { line, all } = await logged({ first: context, last: context, one: list, two: list, cycle });
  expect(line).toMatchObject({
    first: { cause: { errorType: "StoreUnreachable" } },
    last: { cause: { errorType: "StoreUnreachable" } },
    one: [{ errorType: "StoreUnreachable" }],
    two: [{ errorType: "StoreUnreachable" }],
    cycle: { name: "loop", self: "[Circular]" },
  });
  expect(all).not.toContain(secret);
});

test("reads an Exit, a Cause, an Option or an instance without its toJSON", async () => {
  const tagged = new StoreUnreachable({ token: secret });
  class Attempt {
    readonly count = 2;
    readonly error = tagged;
  }
  const { line, all } = await logged({
    exit: Exit.fail(tagged),
    cause: Cause.fail(tagged),
    option: Option.some(tagged),
    attempt: new Attempt(),
    custom: { toJSON: () => ({ token: secret }), error: tagged },
    entries: new Map([["store", tagged]]),
    values: new Set([tagged]),
    at: new Date(0),
  });
  expect(line).toMatchObject({
    attempt: { count: 2, error: { errorType: "StoreUnreachable" } },
    entries: [["store", { errorType: "StoreUnreachable" }]],
    values: [{ errorType: "StoreUnreachable" }],
    at: "1970-01-01T00:00:00.000Z",
  });
  expect(JSON.stringify(line["exit"])).toContain('"errorType":"StoreUnreachable"');
  expect(JSON.stringify(line["cause"])).toContain('"errorType":"StoreUnreachable"');
  expect(JSON.stringify(line["option"])).toContain('"errorType":"StoreUnreachable"');
  expect(all).not.toContain(secret);
});

test("never calls a toJSON given among the fields themselves", async () => {
  const { line, all } = await logged({ toJSON: () => ({ token: secret }), attempts: 2 });
  expect(line).toMatchObject({ message: "fields", attempts: 2 });
  expect(all).not.toContain(secret);
});

test("keeps the host's fields when a plugin logs fields of the same names", async () => {
  const { line } = await logged({ plugin: "other", level: "error", time: "1970-01-01", message: "fake", count: 1 });
  expect(line).toMatchObject({ plugin: "chatty", level: "info", message: "fields", count: 1 });
  expect(line["time"]).not.toBe("1970-01-01");
  expect(Object.keys(line).slice(0, 4)).toEqual(["time", "level", "plugin", "message"]);
});

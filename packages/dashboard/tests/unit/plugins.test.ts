import { describe, expect, test } from "bun:test";
import {
  failureLabel,
  isPluginStatus,
  isPluginTransient,
  optimisticStatus,
  pluginActionFor,
  pluginIdOfPath,
  windowTitle,
} from "../../app/utils/plugins";

describe("plugin status", () => {
  test("accepts the admin API's status shape", () => {
    expect(isPluginStatus({ id: "hello", name: "Hello", state: "enabled" })).toBe(true);
    expect(
      isPluginStatus({ id: "hello", name: "Hello", state: "waiting", waitingFor: ["Database"], suspendedBy: "db" })
    ).toBe(true);
    expect(
      isPluginStatus({ id: "hello", name: "Hello", state: "failed", failure: { reason: "timeout", message: "5s" } })
    ).toBe(true);
  });

  test("rejects anything else", () => {
    expect(isPluginStatus({ id: "hello", name: "Hello", state: "sleeping" })).toBe(false);
    expect(isPluginStatus({ id: "hello", state: "enabled" })).toBe(false);
    expect(isPluginStatus({ id: "hello", name: "Hello", state: "failed", failure: { reason: "oops" } })).toBe(false);
    expect(isPluginStatus({ id: "hello", name: "Hello", state: "waiting", waitingFor: "Database" })).toBe(false);
    expect(isPluginStatus(null)).toBe(false);
  });

  test("labels every failure reason", () => {
    expect(failureLabel("timeout")).toBe("Startup timed out");
    expect(failureLabel("migration")).toBe("Migration failed");
  });

  test("picks the action a toggle performs", () => {
    expect(pluginActionFor("enabled")).toBe("disable");
    expect(pluginActionFor("enabling")).toBe("disable");
    expect(pluginActionFor("waiting")).toBe("disable");
    expect(pluginActionFor("disabled")).toBe("enable");
    expect(pluginActionFor("failed")).toBe("enable");
    expect(pluginActionFor("registered")).toBe("enable");
  });

  test("shows where an action is heading, without the previous failure", () => {
    const failed = {
      id: "hello",
      name: "Hello",
      state: "failed",
      failure: { reason: "error", message: "boom" },
    } as const;
    expect(optimisticStatus(failed, "enable")).toEqual({ id: "hello", name: "Hello", state: "enabling" });
    expect(optimisticStatus({ id: "hello", name: "Hello", state: "enabled" }, "disable")).toMatchObject({
      state: "disabled",
    });
  });

  test("tells the states that change by themselves", () => {
    expect(isPluginTransient("enabling") && isPluginTransient("migrating") && isPluginTransient("waiting")).toBe(true);
    expect(isPluginTransient("enabled")).toBe(false);
    expect(isPluginTransient("failed")).toBe(false);
  });

  test("reads the plugin id of a dashboard path", () => {
    expect(pluginIdOfPath("/plugins/hello")).toBe("hello");
    expect(pluginIdOfPath("/plugins/hello/settings")).toBe("hello");
    expect(pluginIdOfPath("/plugins")).toBeUndefined();
    expect(pluginIdOfPath("/")).toBeUndefined();
  });

  test("titles the window without repeating the product name", () => {
    expect(windowTitle("Plugins", "NTPlatform")).toBe("Plugins - NTPlatform");
    expect(windowTitle(undefined, "NTPlatform")).toBe("NTPlatform");
    expect(windowTitle("NTPlatform", "NTPlatform")).toBe("NTPlatform");
  });
});

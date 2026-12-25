import { describe, expect, test } from "bun:test";
import {
  describeApiVersion,
  failureLabel,
  failureText,
  isPluginLoadFailureList,
  isPluginStatus,
  isPluginStatusList,
  isPluginTransient,
  loadErrorLabel,
  optimisticStatus,
  pluginActionFor,
  pluginActionsFor,
  pluginIdOfPath,
  windowTitle,
  type PluginFailure,
  type PluginState,
} from "../../app/utils/plugins";

const status = (state: PluginState, failure?: PluginFailure) => ({ id: "x", name: "X", state, failure });

describe("packages not loaded", () => {
  const refused = {
    source: "directory",
    package: "stranger",
    pluginId: "stranger",
    error: "NotAllowed",
    installed: false,
    message: "not on the allowlist",
    since: "2026-12-01T10:00:00.000Z",
  };

  test("accepts the admin API's shape, and rejects anything else", () => {
    expect(isPluginLoadFailureList([refused, { ...refused, pluginId: undefined }])).toBe(false);
    const { pluginId: _, ...withoutId } = refused;
    expect(isPluginLoadFailureList([refused, { ...withoutId, error: "InvalidManifest" }])).toBe(true);
    expect(isPluginLoadFailureList([])).toBe(true);
    expect(isPluginLoadFailureList(refused)).toBe(false);
    expect(isPluginLoadFailureList([{ ...refused, error: "Oops" }])).toBe(false);
    expect(isPluginLoadFailureList([{ ...refused, source: "/srv/plugins" }])).toBe(false);
  });

  test("labels each error", () => {
    expect(loadErrorLabel("NotAllowed")).toBe("Not on the allowlist");
    expect(loadErrorLabel("InvalidManifest")).toBe("Invalid manifest");
    expect(loadErrorLabel("ImportFailed")).toBe("Import failed");
    expect(loadErrorLabel("ReplaceFailed")).toBe("Upgrade failed");
  });
});

describe("plugin status", () => {
  test("accepts the admin API's status shape", () => {
    expect(isPluginStatus({ id: "hello", name: "Hello", state: "enabled" })).toBe(true);
    expect(
      isPluginStatus({ id: "hello", name: "Hello", state: "waiting", waitingFor: ["Database"], suspendedBy: "db" })
    ).toBe(true);
    expect(
      isPluginStatus({ id: "hello", name: "Hello", state: "failed", failure: { reason: "timeout", message: "5s" } })
    ).toBe(true);
    expect(isPluginStatus({ id: "db", name: "Db", state: "failed", failure: { reason: "locked", message: "x" } })).toBe(
      true
    );
    const versions = [{ version: 1, deprecated: { since: "2026-01-01T00:00:00.000Z" } }, { version: 2 }];
    expect(isPluginStatus({ id: "hello", name: "Hello", state: "enabled", versions })).toBe(true);
    expect(isPluginStatusList([{ id: "hello", name: "Hello", state: "enabled" }])).toBe(true);
  });

  test("rejects anything else", () => {
    expect(isPluginStatus({ id: "hello", name: "Hello", state: "sleeping" })).toBe(false);
    expect(isPluginStatus({ id: "hello", state: "enabled" })).toBe(false);
    expect(isPluginStatus({ id: "hello", name: "Hello", state: "failed", failure: { reason: "oops" } })).toBe(false);
    expect(isPluginStatus({ id: "hello", name: "Hello", state: "waiting", waitingFor: "Database" })).toBe(false);
    expect(isPluginStatus({ id: "hello", name: "Hello", state: "enabled", versions: [{ version: "1" }] })).toBe(false);
    expect(isPluginStatus(null)).toBe(false);
    expect(isPluginStatusList({ id: "hello", name: "Hello", state: "enabled" })).toBe(false);
  });

  test("describes the API versions a plugin mounted", () => {
    const now = new Date("2027-01-15T12:00:00Z");
    const since = "2026-06-01T00:00:00.000Z";
    expect(describeApiVersion({ version: 2 }, now)).toEqual({ label: "v2", status: "live", text: "v2" });
    expect(describeApiVersion({ version: 1, deprecated: { since } }, now)).toEqual({
      label: "v1",
      status: "deprecated",
      text: "v1 deprecated",
    });
    expect(describeApiVersion({ version: 1, deprecated: { since, sunset: "2027-03-01T00:00:00.000Z" } }, now)).toEqual({
      label: "v1",
      status: "deprecated",
      text: "v1 deprecated, sunset Mar 1, 2027",
    });
    // Past its sunset, the host answers 410 Gone on it.
    expect(describeApiVersion({ version: 1, deprecated: { since, sunset: "2027-01-15T12:00:00.000Z" } }, now)).toEqual({
      label: "v1",
      status: "sunset",
      text: "v1 past its sunset (Jan 15, 2027)",
    });
    expect(describeApiVersion({ version: 1, deprecated: { since, sunset: "soon" } }, now).text).toBe("v1 deprecated");
  });

  test("tells a deprecation announced for later", () => {
    const now = new Date("2027-01-15T12:00:00Z");
    expect(describeApiVersion({ version: 1, deprecated: { since: "2027-02-01T00:00:00.000Z" } }, now)).toEqual({
      label: "v1",
      status: "scheduled",
      text: "v1 deprecated from Feb 1, 2027",
    });
    const both = { since: "2027-02-01T00:00:00.000Z", sunset: "2027-06-01T00:00:00.000Z" };
    expect(describeApiVersion({ version: 1, deprecated: both }, now).text).toBe(
      "v1 deprecated from Feb 1, 2027, sunset Jun 1, 2027"
    );
  });

  test("links a version to its deprecation or sunset page, over http(s) only", () => {
    const now = new Date("2027-01-15T12:00:00Z");
    const since = "2026-06-01T00:00:00.000Z";
    const link = "https://docs.example/v1-deprecation";
    const sunsetLink = "https://docs.example/v1-sunset";
    expect(describeApiVersion({ version: 1, deprecated: { since, link, sunsetLink } }, now).href).toBe(link);
    expect(describeApiVersion({ version: 1, deprecated: { since, sunsetLink } }, now).href).toBe(sunsetLink);
    const gone = { since, sunset: "2027-01-01T00:00:00.000Z", link, sunsetLink };
    expect(describeApiVersion({ version: 1, deprecated: gone }, now).href).toBe(sunsetLink);
    for (const unsafe of ["javascript:alert(1)", "/docs/v1", "data:text/html,x"])
      expect(describeApiVersion({ version: 1, deprecated: { since, link: unsafe } }, now)).not.toHaveProperty("href");
  });

  test("labels every failure reason", () => {
    expect(failureLabel("timeout")).toBe("Startup timed out");
    expect(failureLabel("migration")).toBe("Migration failed");
    expect(failureLabel("locked")).toBe("Another host is migrating it");
    expect(failureLabel("pending")).toBe("Migration still running");
  });

  test("describes a failure with the host's message, never with an older host's plugin text", () => {
    const secret = "/run/secrets/token-XYZ";
    const recent = { hostMessage: true } as const;
    expect(
      failureText({ ...recent, reason: "error", message: "enable failed (TypeError)", errorType: "TypeError" })
    ).toBe("Startup error: enable failed (TypeError)");
    // The host's own messages of these reasons, without an error type.
    const stopping = "the new version is still stopping; enable the plugin again once it has";
    expect(failureText({ ...recent, reason: "error", message: stopping })).toBe(`Startup error: ${stopping}`);
    const noMigrator = "declares migrations, but the host has no migrator";
    expect(failureText({ ...recent, reason: "migration", message: noMigrator })).toBe(
      `Migration failed: ${noMigrator}`
    );
    expect(failureText({ reason: "cycle", message: "dependency cycle: a -> b -> a" })).toBe(
      "Dependency cycle: dependency cycle: a -> b -> a"
    );
    expect(failureText({ reason: "timeout", message: "enable did not finish within 10s" })).toBe(
      "Startup timed out: enable did not finish within 10s"
    );
    // An older host: no marker, so the message may be the plugin's text.
    expect(failureText({ reason: "error", message: secret })).toBe("Startup error");
    expect(failureText({ reason: "migration", message: secret, errorType: "MigrationFailed" })).toBe(
      "Migration failed"
    );
    expect(failureText({ reason: "locked", message: "" })).toBe("Another host is migrating it");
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
    for (const state of ["enabling", "migrating", "waiting"] as const)
      expect(isPluginTransient(status(state))).toBe(true);
    expect(isPluginTransient(status("enabled"))).toBe(false);
    expect(isPluginTransient(status("failed", { reason: "error", message: "boom" }))).toBe(false);
    // The host retries these on its own: polled to show the outcome.
    expect(isPluginTransient(status("failed", { reason: "locked", message: "held" }))).toBe(true);
    expect(isPluginTransient(status("failed", { reason: "pending", message: "slow" }))).toBe(true);
  });

  test("offers both actions for a failure retried automatically", () => {
    expect(pluginActionsFor(status("failed", { reason: "locked", message: "held" }))).toEqual(["enable", "disable"]);
    expect(pluginActionsFor(status("failed", { reason: "interrupted", message: "x" }))).toEqual(["enable", "disable"]);
    expect(pluginActionsFor(status("failed", { reason: "error", message: "boom" }))).toEqual(["enable"]);
    expect(pluginActionsFor(status("enabled"))).toEqual(["disable"]);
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

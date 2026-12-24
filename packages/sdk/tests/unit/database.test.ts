import { describe, expect, test } from "bun:test";
import { definePlugin, pluginSchemaName } from "@neotamia/ntplatform-sdk";
import { pluginSchemaName as fromDatabase } from "@neotamia/ntplatform-sdk/database";

describe("pluginSchemaName", () => {
  test("derives the schema from the id", () => {
    expect(pluginSchemaName("task-board")).toBe("plugin_task_board");
    expect(fromDatabase).toBe(pluginSchemaName);
  });

  test("refuses what is not a plugin id, so nothing reaches a search_path unchecked", () => {
    expect(() => pluginSchemaName("notes, public")).toThrow('Invalid plugin id "notes, public": use kebab-case');
    expect(() => pluginSchemaName('notes"; drop schema public; --')).toThrow("use kebab-case");
  });

  test("refuses an id whose schema name is over 63 bytes", () => {
    expect(pluginSchemaName(`a${"b".repeat(55)}`)).toHaveLength(63);
    expect(() => pluginSchemaName(`a${"b".repeat(56)}`)).toThrow("is too long for a database schema name (63 bytes)");
  });

  test("definePlugin checks it when the plugin has migrations", () => {
    const id = `a${"b".repeat(59)}`;
    expect(() => definePlugin({ id, name: "Long", migrations: "/migrations" })).toThrow("too long");
    expect(definePlugin({ id, name: "Long" }).id).toBe(id);
  });
});

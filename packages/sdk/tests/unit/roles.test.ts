import { describe, expect, test } from "bun:test";
import { definePlugin, pluginRolesProblem } from "@neotamia/ntplatform-sdk";
import { defineRoles } from "@neotamia/ntplatform-sdk/abilities";

const editor = { id: "editor", name: "Editor", rules: [{ action: "read", subject: "Plugin" }] } as const;

describe("plugin roles", () => {
  test("definePlugin keeps the roles a plugin offers", () => {
    const roles = defineRoles([editor]);
    expect(definePlugin({ id: "notes", name: "Notes", roles }).roles).toEqual([editor]);
    expect("roles" in definePlugin({ id: "notes", name: "Notes" })).toBe(false);
  });

  test("refuses roles that are not a list of named roles with kebab-case, distinct ids", () => {
    expect(pluginRolesProblem([editor])).toBeUndefined();
    expect(pluginRolesProblem({})).toBe("roles must be a list");
    expect(pluginRolesProblem([null])).toBe("a role must be an object");
    expect(pluginRolesProblem([{ ...editor, id: "Editor" }])).toBe("a role id must be a kebab-case string");
    expect(pluginRolesProblem([{ ...editor, id: "notes:editor" }])).toBe("a role id must be a kebab-case string");
    expect(pluginRolesProblem([editor, editor])).toBe('the role "editor" is declared twice');
    expect(pluginRolesProblem([{ ...editor, name: " " }])).toBe('the role "editor" needs a name');
    expect(pluginRolesProblem([{ ...editor, description: 1 }])).toBe(
      'the description of the role "editor" must be a string'
    );
    expect(pluginRolesProblem([{ ...editor, rules: ["read"] }])).toBe(
      'the rules of the role "editor" must be a list of objects'
    );
    expect(() => definePlugin({ id: "notes", name: "Notes", roles: [editor, editor] })).toThrow(
      'Invalid roles of plugin "notes": the role "editor" is declared twice'
    );
  });
});

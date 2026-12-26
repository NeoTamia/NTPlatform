import { describe, expect, test } from "bun:test";
import { definePlugin, pluginAuthorizationProblem } from "@neotamia/ntplatform-sdk";
import { defineRoles } from "@neotamia/ntplatform-sdk/abilities";

const editor = {
  id: "editor",
  name: "Editor",
  rules: [
    { action: "read", subject: "Plugin", conditions: { id: "notes" } },
    { action: ["read", "create"], subject: "Note" },
  ],
} as const;
const problem = (subjects: unknown, roles: unknown) => pluginAuthorizationProblem("notes", subjects, roles);
const role = (rules: readonly object[]) => [{ id: "editor", name: "Editor", rules }];

describe("plugin subjects and roles", () => {
  test("definePlugin keeps the subjects a plugin owns and the roles it offers", () => {
    const roles = defineRoles([]);
    const plugin = definePlugin({ id: "notes", name: "Notes", subjects: ["Note"], roles });
    expect(plugin).toMatchObject({ subjects: ["Note"], roles });
    const bare = definePlugin({ id: "notes", name: "Notes" });
    expect("roles" in bare || "subjects" in bare).toBe(false);
  });

  test("subjects are distinct PascalCase names that are not the platform's", () => {
    expect(problem(["Note", "NoteTag"], undefined)).toBeUndefined();
    expect(problem("Note", undefined)).toBe("subjects must be a list");
    expect(problem(["note"], undefined)).toBe("a subject must be a PascalCase name");
    expect(problem(["Plugin"], undefined)).toBe('the subject "Plugin" belongs to the platform');
    expect(problem(["Note", "Note"], undefined)).toBe('the subject "Note" is declared twice');
  });

  test("a role names only the plugin's own subjects, and only its own plugin", () => {
    expect(problem(["Note"], [editor])).toBeUndefined();
    // Another plugin's subject: `Note` here belongs to someone else.
    expect(problem([], role([{ action: "manage", subject: "Note" }]))).toBe(
      'rule 1 of the role "editor" names "Note", which is not a subject of "notes"'
    );
    expect(problem(["Note"], role([{ action: "manage", subject: "all" }]))).toBe(
      'rule 1 of the role "editor" names "all", which is not a subject of "notes"'
    );
    expect(problem(["Note"], role([{ action: "read", subject: ["Note", "Other"] }]))).toContain('names "Other"');
    for (const conditions of [undefined, { id: "other" }, { id: "notes", state: "enabled" }]) {
      expect(problem(["Note"], role([{ action: "enable", subject: "Plugin", conditions }]))).toBe(
        'rule 1 of the role "editor" can only name its own plugin ({ id: "notes" })'
      );
    }
    expect(problem(["Note"], role([{ action: "read" }]))).toBe(
      'rule 1 of the role "editor" needs a subject or a list of them'
    );
  });

  test("roles are named, with kebab-case, distinct ids", () => {
    expect(problem(["Note"], {})).toBe("roles must be a list");
    expect(problem(["Note"], [null])).toBe("a role must be an object");
    expect(problem(["Note"], [{ ...editor, id: "Editor" }])).toBe("a role id must be a kebab-case string");
    expect(problem(["Note"], [{ ...editor, id: "notes:editor" }])).toBe("a role id must be a kebab-case string");
    expect(problem(["Note"], [editor, editor])).toBe('the role "editor" is declared twice');
    expect(problem(["Note"], [{ ...editor, name: " " }])).toBe('the role "editor" needs a name');
    expect(problem(["Note"], [{ ...editor, description: 1 }])).toBe(
      'the description of the role "editor" must be a string'
    );
    expect(problem(["Note"], [{ ...editor, rules: ["read"] }])).toBe(
      'the rules of the role "editor" must be a list of objects'
    );
    expect(() => definePlugin({ id: "notes", name: "Notes", roles: [editor] })).toThrow(
      'Invalid authorization of plugin "notes": rule 2 of the role "editor" names "Note", which is not a subject of "notes"'
    );
  });
});

import { describe, expect, test } from "bun:test";
import { isRoleId, pluginRoleProblem, ruleProblem, rulesOfRoles, rulesProblem } from "@/roles";

describe("rules", () => {
  test("accept what CASL reads: actions and subjects by name, conditions as an object", () => {
    expect(ruleProblem({ action: "read", subject: "Plugin" })).toBeUndefined();
    expect(ruleProblem({ action: ["read", "enable"], subject: ["Plugin"], conditions: { id: "x" } })).toBeUndefined();
    expect(ruleProblem({ action: "manage", subject: "all", inverted: true, reason: "why" })).toBeUndefined();
  });

  test("refuse anything else, saying why", () => {
    expect(ruleProblem("read")).toBe("a rule must be an object");
    expect(ruleProblem({ action: "read", subject: "Plugin", priority: 1 })).toBe('a rule has no "priority"');
    expect(ruleProblem({ subject: "Plugin" })).toBe("a rule needs one action or a list of them");
    expect(ruleProblem({ action: [], subject: "Plugin" })).toBe("a rule needs one action or a list of them");
    expect(ruleProblem({ action: "read", subject: "" })).toBe("a rule needs one subject or a list of them");
    expect(ruleProblem({ action: "read", subject: "Plugin", conditions: [] })).toBe("conditions must be an object");
    expect(ruleProblem({ action: "read", subject: "all", conditions: { id: "x" } })).toBe(
      "a rule on every subject takes no conditions"
    );
    expect(ruleProblem({ action: "read", subject: "Plugin", inverted: "yes" })).toBe("inverted must be a boolean");
    expect(rulesProblem({})).toBe("rules must be a list");
    expect(rulesProblem([{ action: "read", subject: "Plugin" }, {}])).toBe(
      "rule 2: a rule needs one action or a list of them"
    );
  });
});

const role = (rules: readonly object[]) => ({ id: "editor", name: "Editor", rules });

describe("plugin roles", () => {
  test("grant the plugin's own subjects, and only its own plugin", () => {
    expect(pluginRoleProblem("notes", role([{ action: ["read", "create"], subject: "Note" }]))).toBeUndefined();
    expect(
      pluginRoleProblem("notes", role([{ action: "enable", subject: "Plugin", conditions: { id: "notes" } }]))
    ).toBeUndefined();
  });

  test("never every subject, nor another plugin, nor every plugin", () => {
    expect(pluginRoleProblem("notes", role([{ action: "manage", subject: "all" }]))).toBe(
      "rule 1: a plugin's role cannot grant every subject"
    );
    expect(pluginRoleProblem("notes", role([{ action: "read", subject: ["Note", "all"] }]))).toBe(
      "rule 1: a plugin's role cannot grant every subject"
    );
    for (const conditions of [undefined, { id: "other" }, { id: "notes", state: "enabled" }, { name: "notes" }]) {
      expect(pluginRoleProblem("notes", role([{ action: "read", subject: "Plugin", conditions }]))).toBe(
        `rule 1: a plugin's role can only name its own plugin ({ id: "notes" })`
      );
    }
  });
});

describe("roles", () => {
  test("ids are kebab-case, or a plugin's id and its role's", () => {
    expect(isRoleId("platform-admin")).toBe(true);
    expect(isRoleId("notes:editor")).toBe(true);
    for (const id of ["", "Admin", "a:b:c", "notes:", ":editor", "with space"]) expect(isRoleId(id)).toBe(false);
  });

  test("a user's rules follow role ids, so that a later role's denial wins", () => {
    const grant = { action: "read", subject: "Plugin" } as const;
    const deny = { action: "read", subject: "Plugin", inverted: true } as const;
    expect(
      rulesOfRoles([
        { id: "z-deny", rules: [deny] },
        { id: "a-grant", rules: [grant] },
      ])
    ).toEqual([grant, deny]);
  });
});

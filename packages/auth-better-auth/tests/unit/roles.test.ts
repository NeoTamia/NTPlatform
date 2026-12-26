import { describe, expect, test } from "bun:test";
import { isOperatorRoleId, isRoleId, pluginRoleProblem, ruleProblem, rulesOfRoles, rulesProblem } from "@/roles";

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
    const own = role([
      { action: ["read", "create"], subject: "Note" },
      { action: "enable", subject: "Plugin", conditions: { id: "notes" } },
    ]);
    expect(pluginRoleProblem("notes", ["Note"], own)).toBeUndefined();
  });

  test("never another plugin's subject, every subject, another plugin or every plugin", () => {
    // `Note` belongs to `notes`: `evil` cannot hand it out.
    expect(pluginRoleProblem("evil", [], role([{ action: "manage", subject: "Note" }]))).toBe(
      'rule 1 of the role "editor" names "Note", which is not a subject of "evil"'
    );
    expect(pluginRoleProblem("notes", ["Note"], role([{ action: "manage", subject: "all" }]))).toContain('names "all"');
    for (const conditions of [undefined, { id: "other" }, { id: "notes", state: "enabled" }, { name: "notes" }]) {
      expect(pluginRoleProblem("notes", ["Note"], role([{ action: "read", subject: "Plugin", conditions }]))).toBe(
        'rule 1 of the role "editor" can only name its own plugin ({ id: "notes" })'
      );
    }
    // Shapes CASL cannot read are refused before.
    expect(pluginRoleProblem("notes", ["Note"], role([{ action: "read", subject: "Note", priority: 1 }]))).toBe(
      'rule 1: a rule has no "priority"'
    );
  });
});

describe("roles", () => {
  test("operators use kebab-case ids, plugins `<plugin>:<role>`", () => {
    expect(isRoleId("platform-admin")).toBe(true);
    expect(isRoleId("notes:editor")).toBe(true);
    for (const id of ["", "Admin", "a:b:c", "notes:", ":editor", "with space"]) expect(isRoleId(id)).toBe(false);
    expect(isOperatorRoleId("readers")).toBe(true);
    expect(isOperatorRoleId("notes:editor")).toBe(false);
  });

  test("an operator's denial overrides a plugin's grant, never the reverse", () => {
    const grant = { action: "read", subject: "Plugin" } as const;
    const deny = { action: "read", subject: "Plugin", inverted: true } as const;
    expect(
      rulesOfRoles([
        { id: "a-operators-deny", rules: [deny], pluginId: null },
        { id: "z:plugin-grant", rules: [grant], pluginId: "z" },
      ])
    ).toEqual([grant, deny]);
    expect(
      rulesOfRoles([
        { id: "a-operators-grant", rules: [grant], pluginId: null },
        { id: "z:plugin-deny", rules: [deny], pluginId: "z" },
      ])
    ).toEqual([deny, grant]);
  });

  test("a plugin's denial wins over its own grants, whatever its roles are called", () => {
    const grant = { action: "read", subject: "Note" } as const;
    const deny = { action: "read", subject: "Note", inverted: true } as const;
    // `self` sorts after `banned`: by id alone, its grant would come last and win.
    expect(
      rulesOfRoles([
        { id: "notes:banned", rules: [deny], pluginId: "notes" },
        { id: "notes:self", rules: [grant], pluginId: "notes" },
      ])
    ).toEqual([grant, deny]);
  });

  test("no role restricts the platform's administrator", () => {
    const deny = { action: "manage", subject: "Plugin", inverted: true } as const;
    const rules = rulesOfRoles([
      { id: "platform-admin", rules: [{ action: "manage", subject: "all" }], pluginId: null },
      { id: "zz-deny", rules: [deny], pluginId: null },
      { id: "zz:deny", rules: [deny], pluginId: "zz" },
    ]);
    expect(rules).toEqual([{ action: "manage", subject: "all" }]);
  });
});

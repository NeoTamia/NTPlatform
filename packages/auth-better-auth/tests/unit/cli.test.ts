import { describe, expect, test } from "bun:test";
import { AuthAdminError, type BetterAuthBackend } from "@/backend";
import { runAuthCli, type CliIO } from "@/cli";

type Backend = Parameters<typeof runAuthCli>[1];

function fakeBackend(overrides: Partial<Backend> = {}) {
  const calls: unknown[][] = [];
  const record =
    <K extends keyof Backend>(name: K) =>
    async (...args: unknown[]) => {
      calls.push([name, ...args]);
      return undefined as never;
    };
  const backend: Backend = {
    createFirstAdmin: record("createFirstAdmin"),
    createUser: record("createUser"),
    defineRole: record("defineRole"),
    grantRole: record("grantRole"),
    revokeRole: record("revokeRole"),
    listRoles: async () => [{ id: "platform-admin", name: "Admin", description: null, rules: [], pluginId: null }],
    rolesOfUser: async () => ["notes:editor"],
    disableUser: record("disableUser"),
    enableUser: record("enableUser"),
    revokeSessions: async (...args: unknown[]) => {
      calls.push(["revokeSessions", ...args]);
      return 2;
    },
    setPassword: record("setPassword"),
    ...overrides,
  } satisfies Pick<BetterAuthBackend, keyof Backend>;
  return { backend, calls };
}

function io(files: Record<string, string> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const prompts: string[] = [];
  const value: CliIO = {
    readPassword: async prompt => {
      prompts.push(prompt);
      return "a-long-enough-password";
    },
    readFile: async path => {
      const content = files[path];
      if (content === undefined) throw new Error("ENOENT");
      return content;
    },
    out: line => out.push(line),
    err: line => err.push(line),
  };
  return { io: value, out, err, prompts };
}

describe("operator commands", () => {
  test("create the first administrator with a password read from the input, never an argument", async () => {
    const { backend, calls } = fakeBackend();
    const { io: streams, out, prompts } = io();
    const code = await runAuthCli(["create-admin", "--email", "a@example.test", "--name", "Ada"], backend, streams);
    expect(code).toBe(0);
    expect(prompts).toEqual(["Password for a@example.test: "]);
    expect(calls).toEqual([
      ["createFirstAdmin", { email: "a@example.test", name: "Ada", password: "a-long-enough-password" }],
    ]);
    expect(out).toEqual(["Administrator a@example.test created."]);
    // An option it does not know (a password, for instance) is refused.
    expect(await runAuthCli(["create-admin", "--password", "x"], backend, io().io)).toBe(2);
  });

  test("say what an operator can fix, with exit code 1", async () => {
    const { backend } = fakeBackend({
      createFirstAdmin: async () => {
        throw new AuthAdminError("ADMIN_EXISTS", "An administrator already exists");
      },
    });
    const { io: streams, err } = io();
    expect(await runAuthCli(["create-admin", "--email", "a@example.test", "--name", "A"], backend, streams)).toBe(1);
    expect(err).toEqual(["An administrator already exists"]);
    const missing = io();
    expect(await runAuthCli(["create-user", "--email", "a@example.test"], backend, missing.io)).toBe(1);
    expect(missing.err).toEqual(["--name is required"]);
  });

  test("define a role from a JSON file, then grant and revoke it", async () => {
    const { backend, calls } = fakeBackend();
    const rules = [{ action: "read", subject: "Plugin" }];
    const { io: streams } = io({ "role.json": JSON.stringify(rules) });
    expect(
      await runAuthCli(["define-role", "readers", "--name", "Readers", "--rules", "role.json"], backend, streams)
    ).toBe(0);
    expect(await runAuthCli(["grant", "a@example.test", "readers"], backend, streams)).toBe(0);
    expect(await runAuthCli(["revoke", "a@example.test", "readers"], backend, streams)).toBe(0);
    expect(calls).toEqual([
      ["defineRole", { id: "readers", name: "Readers", rules }],
      ["grantRole", "a@example.test", "readers"],
      ["revokeRole", "a@example.test", "readers"],
    ]);
    const unreadable = io();
    expect(await runAuthCli(["define-role", "x", "--name", "X", "--rules", "nope.json"], backend, unreadable.io)).toBe(
      1
    );
    expect(unreadable.err).toEqual(["--rules must name a readable JSON file"]);
  });

  test("list roles and a user's roles, and explain an unknown command", async () => {
    const { backend } = fakeBackend();
    const listing = io();
    expect(await runAuthCli(["roles"], backend, listing.io)).toBe(0);
    expect(listing.out).toEqual(["platform-admin: Admin", "  []"]);
    const held = io();
    expect(await runAuthCli(["user-roles", "a@example.test"], backend, held.io)).toBe(0);
    expect(held.out).toEqual(["notes:editor"]);
    const unknown = io();
    expect(await runAuthCli(["frobnicate"], backend, unknown.io)).toBe(2);
    expect(unknown.err[0]).toBe("Unknown command: frobnicate");
  });

  test("disable and enable an account, end its sessions, and set its password from the input", async () => {
    const { backend, calls } = fakeBackend();
    const streams = io();
    for (const args of [
      ["disable-user", "a@example.test"],
      ["enable-user", "a@example.test"],
      ["revoke-sessions", "a@example.test"],
      ["set-password", "a@example.test"],
    ]) {
      // One command after the other, as an operator types them.
      // oxlint-disable-next-line no-await-in-loop
      expect(await runAuthCli(args, backend, streams.io)).toBe(0);
    }
    expect(calls).toEqual([
      ["disableUser", "a@example.test"],
      ["enableUser", "a@example.test"],
      ["revokeSessions", "a@example.test"],
      ["setPassword", "a@example.test", "a-long-enough-password"],
    ]);
    expect(streams.prompts).toEqual(["New password for a@example.test: "]);
    expect(streams.out).toContain("2 session(s) of a@example.test ended.");
    expect(await runAuthCli(["disable-user"], backend, io().io)).toBe(1);
  });
});

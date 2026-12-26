/**
 * Operator commands of the Better Auth backend: the first administrator, accounts and roles. A
 * host runs them with its own configuration (`apps/api`: `bun run auth <command>`).
 *
 * Passwords are never arguments (they would land in the shell history and the process list): they
 * are read from the standard input, hidden when it is a terminal.
 *
 * @module
 */
import { parseArgs } from "node:util";
import { AuthAdminError, type BetterAuthBackend } from "./backend";

export const AUTH_CLI_USAGE = `Usage: auth <command>

  create-admin --email <email> --name <name>   Create an administrator, while nobody holds platform-admin.
  create-user --email <email> --name <name>    Create an account without any role.
  roles                                        List the roles and their rules.
  define-role <id> --name <name> --rules <file.json> [--description <text>]
                                               Create or replace a role of the operators.
  grant <email> <role>                         Give a role to a user.
  revoke <email> <role>                        Take a role away from a user.
  user-roles <email>                           List the roles of a user.
  disable-user <email>                         Disable an account and end its sessions.
  enable-user <email>                          Let a disabled account sign in again.
  revoke-sessions <email>                      End every session of an account.
  set-password <email>                         Set an account's password and end its sessions.

Passwords are read from the standard input: typed (hidden) in a terminal, or piped.`;

/** Where the commands read and write. */
export interface CliIO {
  /** The password: from a pipe, or typed without echo. */
  readonly readPassword: (prompt: string) => Promise<string>;
  readonly readFile: (path: string) => Promise<string>;
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

type Backend = Pick<
  BetterAuthBackend,
  | "createFirstAdmin"
  | "createUser"
  | "listRoles"
  | "defineRole"
  | "grantRole"
  | "revokeRole"
  | "rolesOfUser"
  | "disableUser"
  | "enableUser"
  | "revokeSessions"
  | "setPassword"
>;

/** Runs one command; resolves with the process exit code. */
export async function runAuthCli(argv: readonly string[], backend: Backend, io: CliIO): Promise<number> {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(argv);
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    io.err(AUTH_CLI_USAGE);
    return 2;
  }
  const { command, positionals, values } = parsed;
  const required = (name: "email" | "name" | "rules") => {
    const value = values[name];
    if (value === undefined || value === "") throw new AuthAdminError("INVALID_INPUT", `--${name} is required`);
    return value;
  };
  const positional = (index: number, name: string) => {
    const value = positionals[index];
    if (value === undefined) throw new AuthAdminError("INVALID_INPUT", `<${name}> is required`);
    return value;
  };
  try {
    switch (command) {
      case "create-admin":
      case "create-user": {
        const email = required("email");
        const name = required("name");
        const password = await io.readPassword(`Password for ${email}: `);
        if (command === "create-admin") await backend.createFirstAdmin({ email, name, password });
        else await backend.createUser({ email, name, password });
        io.out(command === "create-admin" ? `Administrator ${email} created.` : `User ${email} created.`);
        return 0;
      }
      case "roles":
        for (const role of await backend.listRoles()) {
          const origin = role.pluginId === null ? "" : ` (plugin ${role.pluginId})`;
          io.out(`${role.id}${origin}: ${role.name}`);
          io.out(`  ${JSON.stringify(role.rules)}`);
        }
        return 0;
      case "define-role": {
        const id = positional(0, "id");
        let rules: unknown;
        try {
          rules = JSON.parse(await io.readFile(required("rules")));
        } catch (error) {
          if (error instanceof AuthAdminError) throw error;
          throw new AuthAdminError("INVALID_INPUT", "--rules must name a readable JSON file");
        }
        const description = values.description;
        await backend.defineRole({ id, name: required("name"), rules, ...(description ? { description } : {}) });
        io.out(`Role ${id} saved.`);
        return 0;
      }
      case "grant":
      case "revoke": {
        const email = positional(0, "email");
        const role = positional(1, "role");
        if (command === "grant") await backend.grantRole(email, role);
        else await backend.revokeRole(email, role);
        io.out(command === "grant" ? `${email} now holds ${role}.` : `${email} no longer holds ${role}.`);
        return 0;
      }
      case "disable-user":
      case "enable-user": {
        const email = positional(0, "email");
        if (command === "disable-user") await backend.disableUser(email);
        else await backend.enableUser(email);
        io.out(
          command === "disable-user" ? `${email} is disabled; its sessions ended.` : `${email} may sign in again.`
        );
        return 0;
      }
      case "revoke-sessions": {
        const email = positional(0, "email");
        io.out(`${await backend.revokeSessions(email)} session(s) of ${email} ended.`);
        return 0;
      }
      case "set-password": {
        const email = positional(0, "email");
        await backend.setPassword(email, await io.readPassword(`New password for ${email}: `));
        io.out(`Password of ${email} set; its sessions ended.`);
        return 0;
      }
      case "user-roles":
        for (const role of await backend.rolesOfUser(positional(0, "email"))) io.out(role);
        return 0;
      default:
        io.err(command === undefined ? "No command given." : `Unknown command: ${command}`);
        io.err(AUTH_CLI_USAGE);
        return 2;
    }
  } catch (error) {
    if (!(error instanceof AuthAdminError)) throw error;
    io.err(error.message);
    return 1;
  }
}

function parse(argv: readonly string[]) {
  const { positionals, values } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: true,
    options: {
      email: { type: "string" },
      name: { type: "string" },
      rules: { type: "string" },
      description: { type: "string" },
    },
  });
  const [command, ...rest] = positionals;
  return { command, positionals: rest, values };
}

/**
 * The password from the standard input: the whole pipe without its final line break, or a line
 * typed in a terminal without echo.
 */
export async function readPasswordFromStdin(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) return (await new Response(Bun.stdin.stream()).text()).replace(/\r?\n$/, "");
  process.stderr.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  try {
    return await new Promise<string>((resolve, reject) => {
      let typed = "";
      const onData = (chunk: string) => {
        for (const character of chunk) {
          if (character === "\r" || character === "\n") {
            stdin.off("data", onData);
            process.stderr.write("\n");
            resolve(typed);
            return;
          }
          if (character === "\u0003") {
            stdin.off("data", onData);
            reject(new AuthAdminError("INVALID_INPUT", "Cancelled"));
            return;
          }
          if (character === "\u007f" || character === "\b") typed = typed.slice(0, -1);
          else typed += character;
        }
      };
      stdin.on("data", onData);
    });
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
  }
}

/**
 * Prepares the database of the Better Auth end-to-end tests (`playwright.auth.config.ts`), then
 * exits: the authentication tables from scratch, and the accounts created with the operator
 * commands, as an operator would. Run with the API's environment (`TEST_DATABASE_URL` as
 * `DATABASE_URL`, `AUTH_BACKEND=better-auth`).
 */
import { fileURLToPath } from "node:url";
import { createDatabase } from "@neotamia/ntplatform-database";
import { sql } from "drizzle-orm";

const databaseUrl = process.env.DATABASE_URL ?? "";
if (!new URL(databaseUrl).pathname.toLowerCase().includes("test")) {
  throw new Error("The end-to-end tests run on a database whose name contains 'test'");
}

const { client, db } = createDatabase(databaseUrl, { max: 1 });
await db.execute(sql`drop schema if exists ntplatform_auth cascade`);
await db.execute(sql`drop table if exists ntplatform_migrations.ntplatform_auth`);
await client.end();

const cli = fileURLToPath(new URL("../../src/auth-cli.ts", import.meta.url));
async function auth(args: readonly string[], password?: string) {
  const child = Bun.spawn(["bun", cli, ...args], {
    stdin: password === undefined ? "ignore" : new Blob([`${password}\n`]),
    stdout: "inherit",
    stderr: "inherit",
  });
  if ((await child.exited) !== 0) throw new Error(`auth ${args[0]} failed`);
}

const role = fileURLToPath(new URL("e2e-operator-role.json", import.meta.url));
await auth(["create-admin", "--email", "admin@ntplatform.test", "--name", "Admin"], "e2e-admin-password");
await auth(["create-user", "--email", "operator@ntplatform.test", "--name", "Operator"], "e2e-operator-password");
await auth(["define-role", "alpha-operator", "--name", "Alpha operator", "--rules", role]);
await auth(["grant", "operator@ntplatform.test", "alpha-operator"]);

/**
 * Operator commands of the Better Auth backend, with the API's configuration (`.env`, or the
 * container's environment): `bun run auth create-admin --email <email> --name <name>`, the password
 * typed or piped. See `@neotamia/ntplatform-auth-better-auth/cli` for every command.
 *
 * @module
 */
import { log } from "@neotamia/ntplatform-http";
import { AuthBackendNotInstalled, importBackend, loadBetterAuth } from "./auth/load";
import { loadApiEnv } from "./env";

const env = await loadApiEnv();
if (env.auth.backend !== "better-auth") {
  console.error("AUTH_BACKEND is not better-auth: this host has no accounts to manage.");
  process.exit(2);
}
const [{ openBetterAuth }, { readPasswordFromStdin, runAuthCli }] = await Promise.all([
  loadBetterAuth(),
  importBackend(() => import("@neotamia/ntplatform-auth-better-auth/cli")),
]).catch((error: unknown) => {
  if (!(error instanceof AuthBackendNotInstalled)) throw error;
  console.error(error.message);
  return process.exit(2);
});
// Its logs would mix with the command's output: only errors, on stderr, as the API writes them.
const backend = await openBetterAuth(env, env.auth, (level, event, fields) => {
  if (level === "error") log(level, event, fields);
});
let code = 1;
try {
  code = await runAuthCli(process.argv.slice(2), backend, {
    readPassword: readPasswordFromStdin,
    readFile: path => Bun.file(path).text(),
    out: line => console.info(line),
    err: line => console.error(line),
  });
} finally {
  await backend.close();
}
process.exit(code);

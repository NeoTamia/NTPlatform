/**
 * The Better Auth backend, as this host runs it. Only `index.ts` and `auth-cli.ts` import this
 * module, dynamically and only when `AUTH_BACKEND=better-auth`: a host with the admin token never
 * loads Better Auth. The bundle leaves the package out (`--external`): the image installs it only
 * with `AUTH_BACKENDS` (see `./load`).
 *
 * @module
 */
import { createBetterAuthBackend, migrateAuth, type BetterAuthBackend } from "@neotamia/ntplatform-auth-better-auth";
import { RequestAbilities, type Log } from "@neotamia/ntplatform-http";
import type { ApiEnv } from "../env";
import type { HostAuth } from "../host";

type BetterAuthEnv = Extract<ApiEnv["auth"], { backend: "better-auth" }>;

/** Migrates the authentication tables, then creates the backend. */
export async function openBetterAuth(env: ApiEnv, auth: BetterAuthEnv, log: Log): Promise<BetterAuthBackend> {
  log("info", "auth.migrations.started");
  await migrateAuth(env.databaseUrl);
  log("info", "auth.migrations.completed");
  const backend = createBetterAuthBackend({
    databaseUrl: env.databaseUrl,
    secret: auth.secret,
    baseURL: auth.url,
    trustedOrigins: env.corsOrigins,
    allowSignUp: auth.allowSignUp,
    clientAddress: { trustedProxies: auth.trustedProxies, header: auth.clientAddressHeader },
    rateLimit: auth.rateLimit,
    log: (level, event) => log(level, event),
  });
  await backend.ensurePlatformRoles();
  // Before any plugin loads: the plugin manager asks who owns each subject (`subjectOwner`).
  await backend.loadSubjectOwners();
  return backend;
}

/**
 * What the host needs from the backend. With an admin token, a request that carries an
 * `Authorization` header is checked against it (a machine client), any other one by its session.
 */
export function hostAuthOf(
  backend: Pick<BetterAuthBackend, "abilities" | "routes" | "syncPluginRoles" | "subjectOwnerOf">,
  log: Log,
  adminToken: string | undefined
): HostAuth {
  return {
    abilities: RequestAbilities.bearerTokenOr(adminToken, backend.abilities),
    routes: backend.routes,
    cookies: true,
    subjectOwner: subject => backend.subjectOwnerOf(subject),
    syncPluginRoles: async (declarations, contested) => {
      const { created, updated, refused, retired } = await backend.syncPluginRoles(declarations, contested);
      for (const id of created) log("info", "auth.role.created", { role: id });
      for (const id of updated) log("info", "auth.role.updated", { role: id });
      for (const { id } of refused) log("warn", "auth.role.refused", { role: id });
      for (const id of retired) log("warn", "auth.role.retired", { role: id });
    },
  };
}

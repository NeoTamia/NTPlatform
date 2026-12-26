import { defineConfig } from "drizzle-kit";

// `bun run db:generate` writes the next migration of the authentication tables from the schema.
// Migrations are applied by `migrateAuth`, under its own advisory lock.
export default defineConfig({
  dialect: "postgresql",
  out: "./auth-migrations",
  schema: "./src/schema.ts",
  schemaFilter: ["ntplatform_auth"],
});

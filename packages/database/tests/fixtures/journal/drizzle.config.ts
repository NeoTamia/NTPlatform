import { pluginSchemaName } from "@neotamia/ntplatform-sdk/database";
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  out: "./migrations",
  schema: "./schema.ts",
  schemaFilter: [pluginSchemaName("journal")],
});

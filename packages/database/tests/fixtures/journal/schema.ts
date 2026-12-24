import { pluginSchema } from "@neotamia/ntplatform-sdk/database";
import { text, uuid } from "drizzle-orm/pg-core";

/** Exported so that drizzle-kit creates the schema in the first migration. */
export const schema = pluginSchema("journal");

/** Both fixture plugins name their table `entries`: each one lives in its own schema. */
export const entries = schema.table("entries", {
  id: uuid("id").primaryKey(),
  body: text("body").notNull(),
});

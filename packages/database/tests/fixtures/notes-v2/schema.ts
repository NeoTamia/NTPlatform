import { pluginSchema } from "@neotamia/ntplatform-sdk/database";
import { boolean, text, uuid } from "drizzle-orm/pg-core";

/** Exported so that drizzle-kit creates the schema in the first migration. */
export const schema = pluginSchema("notes");

/** Version 2 of the notes fixture: adds a column. */
export const entries = schema.table("entries", {
  id: uuid("id").primaryKey(),
  body: text("body").notNull(),
  pinned: boolean("pinned").notNull().default(false),
});

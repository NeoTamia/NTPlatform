import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

export interface DatabaseOptions {
  /** Connections of the pool. Defaults to 10. */
  readonly max?: number;
}

export function createDatabase(databaseUrl: string, options: DatabaseOptions = {}) {
  const client = postgres(databaseUrl, { max: options.max ?? 10 });
  return { client, db: drizzle({ client }) };
}

export type Database = ReturnType<typeof createDatabase>["db"];

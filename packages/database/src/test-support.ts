import { sql } from "drizzle-orm";
import { createDatabase } from "./client";
import { runMigrations } from "./migrations";

/** `TEST_DATABASE_URL`, once checked that it names a test database. */
export function testDatabaseUrl(): string {
  const databaseUrl = process.env.TEST_DATABASE_URL;
  if (!databaseUrl || !new URL(databaseUrl).pathname.toLowerCase().includes("test")) {
    throw new Error("A safe TEST_DATABASE_URL containing 'test' in its database name is required");
  }
  return databaseUrl;
}

export async function createTestDatabase() {
  const databaseUrl = testDatabaseUrl();
  const database = createDatabase(databaseUrl);
  await runMigrations(databaseUrl);
  await database.db.execute(sql`truncate table todos`);
  return database;
}

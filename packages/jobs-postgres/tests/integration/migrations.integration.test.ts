import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { createDatabase } from "@neotamia/ntplatform-database";
import { testDatabaseUrl } from "@neotamia/ntplatform-database/test-support";
import { JOBS_MIGRATIONS_TABLE, JOBS_SCHEMA, runJobsMigrations } from "../../src";

const databaseUrl = testDatabaseUrl();

test("hosts migrating together apply each migration once, under the backend's lock", async () => {
  const { client } = createDatabase(databaseUrl);
  try {
    // Contract tests of other runs left rows: start from an empty schema.
    await client.unsafe(`drop schema if exists "${JOBS_SCHEMA}" cascade`);
    await client.unsafe(`drop table if exists "${JOBS_MIGRATIONS_TABLE.schema}"."${JOBS_MIGRATIONS_TABLE.table}"`);
    await Promise.all([runJobsMigrations(databaseUrl), runJobsMigrations(databaseUrl), runJobsMigrations(databaseUrl)]);
    await runJobsMigrations(databaseUrl);
    const folders = await readdir(new URL("../../migrations", import.meta.url));
    const [recorded] = await client.unsafe<{ applied: number }[]>(
      `select count(*)::int as applied from "${JOBS_MIGRATIONS_TABLE.schema}"."${JOBS_MIGRATIONS_TABLE.table}"`
    );
    expect(recorded?.applied).toBe(folders.length);
    const tables = await client<{ name: string }[]>`
      select table_name as name from information_schema.tables where table_schema = ${JOBS_SCHEMA} order by 1`;
    expect(tables.map(({ name }) => name)).toEqual(["jobs", "rate_limits", "schedules"]);
  } finally {
    await client.end();
  }
});

import { afterAll, beforeAll, expect, test } from "bun:test";
import { createTestDatabase } from "@neotamia/ntplatform-database/test-support";
import { sql } from "drizzle-orm";
import { createHost, type Host } from "@/host";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let host: Host;

beforeAll(async () => {
  database = await createTestDatabase();
  host = await createHost({
    corsOrigins: [],
    adminToken: undefined,
    log: () => {},
    isReady: async () => {
      await database.db.execute(sql`select 1`);
      return true;
    },
  });
});

afterAll(async () => {
  await host.runtime.dispose();
  await database.client.end();
});

test("is ready once the database answers", async () => {
  const response = await host.app.handle(new Request("http://localhost/ready"));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: "ready" });
});

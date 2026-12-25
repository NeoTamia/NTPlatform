import { expect, test } from "bun:test";
import { makeHost } from "./support";

const secret = "/run/secrets/token-XYZ";

/** An error that says the secret in its message and in its class name. */
class Leak extends Error {
  override name = secret;
}

test("logs an error thrown outside the runner by its type only", async () => {
  const lines: string[] = [];
  // `/ready` calls the host's check itself: what it throws goes to Elysia's error handler.
  const { request } = makeHost({
    isReady: () => Promise.reject(new Leak(secret)),
    log: (level, event, fields) => void lines.push(JSON.stringify({ level, event, ...fields })),
  });
  const response = await request("/ready");
  expect(response.status).toBe(500);
  const failed = lines.filter(line => line.includes('"request.failed"'));
  expect(failed).toHaveLength(1);
  expect(failed[0]).toContain('"errorType":"Error"');
  expect([...lines, await response.text()].join("\n")).not.toContain(secret);
});

import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

// The dashboard with the Better Auth layer against the real API (`AUTH_BACKEND=better-auth`) on
// the PostgreSQL test database: sign-in, rights, sign-out. `playwright.config.ts` covers the
// dashboard alone, its API mocked.
const webPort = Number(process.env.E2E_AUTH_WEB_PORT ?? "3110");
const apiPort = Number(process.env.E2E_AUTH_API_PORT ?? "3111");
const webBaseURL = `http://127.0.0.1:${webPort}`;
const apiBaseURL = `http://127.0.0.1:${apiPort}`;
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error("TEST_DATABASE_URL is required by the Better Auth end-to-end tests");
const local = (path: string) => fileURLToPath(new URL(path, import.meta.url));

const api = {
  AUTH_BACKEND: "better-auth",
  DATABASE_URL: databaseUrl,
  // Test values only: the server starts and stops with the tests.
  BETTER_AUTH_SECRET: "e2e-better-auth-secret-of-at-least-32-characters",
  BETTER_AUTH_URL: apiBaseURL,
  CORS_ORIGINS: webBaseURL,
  NODE_ENV: "test",
  PLUGINS_DIR: local("./apps/api/tests/fixtures/e2e-plugins"),
  PLUGINS_WATCH: "false",
};

export default defineConfig({
  expect: { timeout: 10_000 },
  forbidOnly: Boolean(process.env.CI),
  fullyParallel: false,
  outputDir: "./test-results/playwright-auth",
  reporter: process.env.CI ? [["github"], ["html", { open: "never", outputFolder: "playwright-report-auth" }]] : "list",
  retries: process.env.CI ? 1 : 0,
  testDir: "./apps/web/tests/e2e-auth",
  testMatch: "**/*.e2e.ts",
  timeout: 45_000,
  use: {
    baseURL: webBaseURL,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    video: "retain-on-failure",
  },
  webServer: [
    {
      command: "bun apps/api/tests/fixtures/e2e-auth.ts && bun apps/api/src/index.ts",
      env: { ...process.env, ...api, API_HOST: "127.0.0.1", API_PORT: String(apiPort) },
      reuseExistingServer: false,
      timeout: 120_000,
      url: `${apiBaseURL}/ready`,
    },
    {
      command: "bun --bun run --cwd apps/web build && bun apps/web/.output/server/index.mjs",
      env: {
        ...process.env,
        AUTH_BACKEND: "better-auth",
        HOST: "127.0.0.1",
        NUXT_PUBLIC_API_BASE_URL: apiBaseURL,
        PORT: String(webPort),
      },
      reuseExistingServer: false,
      timeout: 180_000,
      url: webBaseURL,
    },
  ],
  workers: 1,
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});

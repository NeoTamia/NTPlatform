import { defineConfig, devices } from "@playwright/test";

const webPort = 3100;
const webBaseURL = `http://127.0.0.1:${webPort}`;
// Never reached: the tests intercept every request to it (the admin API is mocked per test).
const apiBaseURL = "http://api.ntplatform.test";
/** Set in the production server's environment; `admin-token.e2e.ts` checks it never reaches a page. */
const productionAdminToken = "e2e-admin-token-that-must-stay-server-side";

export default defineConfig({
  expect: { timeout: 10_000 },
  forbidOnly: Boolean(process.env.CI),
  fullyParallel: false,
  outputDir: "./test-results/playwright",
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  retries: process.env.CI ? 1 : 0,
  testDir: "./apps/web/tests/e2e",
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
      // The production build, with the fixture plugin layer: the dev server's cold start re-optimizes
      // dependencies and can fail the first page load with "Failed to fetch dynamically imported module".
      command: "bun --bun run --cwd apps/web build && bun apps/web/.output/server/index.mjs",
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        NTPLATFORM_PLUGINS_DIR: "tests/fixtures/plugins",
        NUXT_PUBLIC_API_BASE_URL: apiBaseURL,
        // A production build must not publish it: `admin-token.e2e.ts` checks the page.
        NUXT_PUBLIC_ADMIN_TOKEN: productionAdminToken,
        PORT: String(webPort),
      },
      reuseExistingServer: false,
      timeout: 180_000,
      url: webBaseURL,
    },
  ],
  workers: 1,
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
});

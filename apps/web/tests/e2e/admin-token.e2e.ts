import { expect, test } from "@playwright/test";

/** The value playwright.config.ts gives the production server. */
const productionAdminToken = "e2e-admin-token-that-must-stay-server-side";

// The dashboard sends NUXT_PUBLIC_ADMIN_TOKEN in development only. Public runtime config is written
// into the page, so a production build must not even declare the key: the server below runs with
// the variable set, and no visitor may read it.
test("a production build does not publish NUXT_PUBLIC_ADMIN_TOKEN", async ({ page, request }) => {
  const html = await (await request.get("/")).text();
  expect(html).toContain("api.ntplatform.test");
  expect(html).not.toContain(productionAdminToken);

  await page.route("http://api.ntplatform.test/**", route => route.fulfill({ status: 200, json: [] }));
  await page.goto("/");
  const config = await page.evaluate(() => JSON.stringify(Reflect.get(window, "__NUXT__") ?? {}));
  expect(config).not.toContain(productionAdminToken);
  expect(config).not.toContain("adminToken");
});

import { expect, type Page, test } from "@playwright/test";

// The real API with Better Auth (`playwright.auth.config.ts`): `apps/api/tests/fixtures/e2e-auth.ts`
// created the accounts with the operator commands. The operator holds a role that may enable and
// disable the plugin `alpha`, and only read `bravo`.
const operator = { email: "operator@ntplatform.test", password: "e2e-operator-password" };

const row = (page: Page, id: string) => page.locator(`li[data-plugin="${id}"]`);

/** A request from the page, as the dashboard sends it: with the session cookie, to the API. */
async function fromPage(page: Page, path: string, method = "GET") {
  const api = process.env.E2E_AUTH_API_PORT ?? "3111";
  return await page.evaluate(
    async ({ url, method: verb }) => {
      const response = await fetch(url, { method: verb, credentials: "include" });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    },
    { url: `http://127.0.0.1:${api}${path}`, method }
  );
}

async function signIn(page: Page, email: string, password: string) {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

test("signs in, acts within the user's rights, and signs out", async ({ page }) => {
  // Signed out, every page leads to the sign-in page.
  await page.goto("/plugins");
  await expect(page).toHaveURL(/\/login\?redirect=\/plugins$/);
  await expect(page).toHaveTitle("Sign in - NTPlatform");

  await signIn(page, operator.email, "not-the-password");
  await expect(page.getByRole("alert")).toContainText("Wrong email or password");

  await signIn(page, operator.email, operator.password);
  await expect(page).toHaveURL(/\/plugins$/);
  await expect(page.getByText("Operator", { exact: true })).toBeVisible();
  await expect(row(page, "alpha").getByTestId("plugin-state")).toHaveText("Enabled");
  await expect(row(page, "bravo").getByTestId("plugin-state")).toHaveText("Enabled");

  // Allowed: the role grants `disable` and `enable` on alpha.
  await row(page, "alpha").getByRole("button", { name: "Disable Alpha" }).click();
  await expect(row(page, "alpha").getByTestId("plugin-state")).toHaveText("Disabled");
  await row(page, "alpha").getByRole("button", { name: "Enable Alpha" }).click();
  await expect(row(page, "alpha").getByTestId("plugin-state")).toHaveText("Enabled");

  // Refused: the dashboard does not offer it, and the API refuses it anyway.
  const disableBravo = row(page, "bravo").getByRole("button", { name: "Disable Bravo" });
  await expect(disableBravo).toHaveAttribute("aria-disabled", "true");
  // Playwright waits for an `aria-disabled` button to be enabled: `force` clicks it as a user can.
  await disableBravo.click({ force: true });
  await expect(row(page, "bravo").getByTestId("plugin-state")).toHaveText("Enabled");
  const refused = await fromPage(page, "/api/v1/plugins/bravo/disable", "POST");
  expect(refused.status).toBe(403);
  expect(refused.body).toMatchObject({ code: "FORBIDDEN" });

  // Signed out, the session is gone for the API too.
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect((await fromPage(page, "/api/v1/me")).body).toEqual({ principal: null, rules: [] });
  expect((await fromPage(page, "/api/v1/plugins")).status).toBe(403);
  await page.goto("/plugins");
  await expect(page).toHaveURL(/\/login\?redirect=\/plugins$/);
});

test("the administrator created with the operator command may do everything", async ({ page }) => {
  await page.goto("/login");
  await signIn(page, "admin@ntplatform.test", "e2e-admin-password");
  await expect(page).toHaveURL(/\/plugins$/);
  const disableBravo = row(page, "bravo").getByRole("button", { name: "Disable Bravo" });
  await expect(disableBravo).not.toHaveAttribute("aria-disabled", "true");
  await disableBravo.click();
  await expect(row(page, "bravo").getByTestId("plugin-state")).toHaveText("Disabled");
  await row(page, "bravo").getByRole("button", { name: "Enable Bravo" }).click();
  await expect(row(page, "bravo").getByTestId("plugin-state")).toHaveText("Enabled");
});

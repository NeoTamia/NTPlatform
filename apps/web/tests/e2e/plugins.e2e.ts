import { expect, type Page, type Route, test } from "@playwright/test";

// The admin API is not part of this app: every test mocks it with route interception, following
// the shared contract (`/api/v1/plugins`, RFC 9457 problem documents).
interface PluginStatus {
  id: string;
  name: string;
  state: "registered" | "enabling" | "migrating" | "enabled" | "waiting" | "disabled" | "failed";
  failure?: {
    reason: "error" | "timeout" | "interrupted" | "contract" | "cycle" | "migration" | "locked" | "pending";
    message: string;
    hostMessage?: true;
    errorType?: string;
  };
  waitingFor?: string[];
  suspendedBy?: string;
  versions?: { version: number; deprecated?: { since: string; sunset?: string; link?: string } }[];
}

interface PluginLoadFailure {
  source: "directory" | "dependency" | "path";
  package: string;
  pluginId?: string;
  error: string;
  installed: boolean;
  message: string;
  since: string;
}

const api = "http://api.ntplatform.test/api/v1/plugins";
const loadFailuresApi = "http://api.ntplatform.test/api/v1/plugin-load-failures";

const json = (route: Route, body: unknown, status = 200, contentType = "application/json") =>
  route.fulfill({ status, contentType, body: JSON.stringify(body) });

async function mockPluginsApi(page: Page, plugins: PluginStatus[], loadFailures: PluginLoadFailure[] = []) {
  const state = new Map(plugins.map(plugin => [plugin.id, plugin]));
  await page.route(api, route => json(route, [...state.values()]));
  await page.route(loadFailuresApi, route => json(route, loadFailures));
  return state;
}

const row = (page: Page, id: string) => page.locator(`li[data-plugin="${id}"]`);

test("lists the plugins with their state", async ({ page }) => {
  await mockPluginsApi(page, [
    { id: "hello", name: "Hello", state: "enabled" },
    { id: "greeter", name: "Greeter", state: "waiting", waitingFor: ["Database"], suspendedBy: "postgres" },
    {
      id: "broken",
      name: "Broken",
      state: "failed",
      failure: { reason: "error", message: "enable failed (TypeError)", hostMessage: true, errorType: "TypeError" },
    },
  ]);
  await page.goto("/");

  await expect(page).toHaveURL(/\/plugins$/);
  await expect(page).toHaveTitle("Plugins - NTPlatform");
  await expect(row(page, "hello").getByTestId("plugin-state")).toHaveText("Enabled");
  await expect(row(page, "greeter").getByTestId("plugin-state")).toHaveText("Waiting");
  await expect(row(page, "greeter")).toContainText("Waiting for Database.");
  await expect(row(page, "greeter")).toContainText("It was running until postgres was disabled.");
  await expect(row(page, "broken").getByTestId("plugin-failure")).toHaveText(
    "Startup error: enable failed (TypeError)"
  );
});

test("lists the packages the host could not load, below the plugins", async ({ page }) => {
  await mockPluginsApi(
    page,
    [{ id: "hello", name: "Hello", state: "enabled", versions: [{ version: 1 }] }],
    [
      {
        source: "directory",
        package: "@acme/broken",
        error: "InvalidManifest",
        installed: false,
        message: "Invalid plugin package: package.json is missing or is not valid JSON",
        since: "2026-11-30T08:00:00.000Z",
      },
      {
        source: "directory",
        package: "stranger",
        pluginId: "stranger",
        error: "NotAllowed",
        installed: false,
        message: 'Plugin "stranger" is not on the allowlist: its code was not run',
        since: "2026-12-01T10:00:00.000Z",
      },
    ]
  );
  await page.goto("/plugins");

  const section = page.getByTestId("plugin-load-failures");
  await expect(section.getByRole("heading", { name: "Packages not loaded" })).toBeVisible();
  const packages = section.getByRole("list").getByRole("listitem");
  await expect(packages).toHaveCount(2);
  await expect(packages.getByTestId("plugin-load-error")).toHaveText(["Invalid manifest", "Not on the allowlist"]);
  await expect(packages.nth(1).getByTestId("plugin-load-message")).toHaveText(
    'Plugin "stranger" is not on the allowlist: its code was not run'
  );
  await expect(packages.nth(1).locator("time")).toHaveAttribute("datetime", "2026-12-01T10:00:00.000Z");
  await expect(row(page, "hello").getByTestId("plugin-state")).toHaveText("Enabled");
});

test("shows no section when every package loaded", async ({ page }) => {
  await mockPluginsApi(page, [{ id: "hello", name: "Hello", state: "enabled" }]);
  await page.goto("/plugins");
  await expect(row(page, "hello").getByTestId("plugin-state")).toHaveText("Enabled");
  await expect(page.getByTestId("plugin-load-failures")).toHaveCount(0);
});

test("shows the API versions of an enabled plugin and flags a deprecated one", async ({ page }) => {
  await mockPluginsApi(page, [
    {
      id: "hello",
      name: "Hello",
      state: "enabled",
      versions: [
        {
          version: 1,
          deprecated: {
            since: "2026-01-01T00:00:00.000Z",
            sunset: "2999-03-01T00:00:00.000Z",
            link: "https://docs.example/v1",
          },
        },
        { version: 2, deprecated: { since: "2999-01-01T00:00:00.000Z" } },
        { version: 3 },
      ],
    },
  ]);
  await page.goto("/plugins");

  const versions = row(page, "hello").getByTestId("plugin-versions");
  await expect(versions.locator("[data-version]")).toHaveText([
    "v1 deprecated, sunset Mar 1, 2999",
    "v2 deprecated from Jan 1, 2999",
    "v3",
  ]);
  await expect(versions.locator("[data-version=v1]")).toHaveAttribute("data-status", "deprecated");
  await expect(versions.locator("[data-version=v2]")).toHaveAttribute("data-status", "scheduled");
  await expect(versions.getByRole("link", { name: /v1 deprecated/ })).toHaveAttribute(
    "href",
    "https://docs.example/v1"
  );
});

test("enables a plugin with optimistic feedback", async ({ page }) => {
  const state = await mockPluginsApi(page, [{ id: "hello", name: "Hello", state: "disabled" }]);
  const { promise: answered, resolve: release } = Promise.withResolvers<void>();
  await page.route(`${api}/hello/enable`, async route => {
    await answered;
    const enabled: PluginStatus = { id: "hello", name: "Hello", state: "enabled" };
    state.set("hello", enabled);
    await json(route, enabled);
  });
  await page.goto("/plugins");

  await page.getByRole("button", { name: "Enable Hello" }).click();
  await expect(row(page, "hello").getByTestId("plugin-state")).toHaveText("Starting");
  release();
  await expect(row(page, "hello").getByTestId("plugin-state")).toHaveText("Enabled");
  await expect(page.getByRole("button", { name: "Disable Hello" })).toBeEnabled();
});

test("treats an enable that waits for services as progress, not an error", async ({ page }) => {
  const state = await mockPluginsApi(page, [{ id: "greeter", name: "Greeter", state: "disabled" }]);
  await page.route(`${api}/greeter/enable`, async route => {
    const waiting: PluginStatus = { id: "greeter", name: "Greeter", state: "waiting", waitingFor: ["Database"] };
    state.set("greeter", waiting);
    await json(route, waiting);
  });
  await page.goto("/plugins");

  await page.getByRole("button", { name: "Enable Greeter" }).click();
  await expect(row(page, "greeter").getByTestId("plugin-state")).toHaveText("Waiting");
  const toast = page.getByRole("region", { name: /notifications/i }).getByRole("listitem");
  await expect(toast).toContainText("Greeter is waiting for its services");
  await expect(page.getByRole("button", { name: "Disable Greeter" })).toBeEnabled();
});

test("rolls back and shows the problem when an action is denied", async ({ page }) => {
  await mockPluginsApi(page, [{ id: "hello", name: "Hello", state: "enabled" }]);
  await page.route(`${api}/hello/disable`, route =>
    json(
      route,
      {
        type: "forbidden",
        code: "FORBIDDEN",
        title: "Forbidden",
        status: 403,
        detail: "You may not disable hello.",
        requestId: "7f1c",
      },
      403,
      "application/problem+json"
    )
  );
  await page.goto("/plugins");

  await page.getByRole("button", { name: "Disable Hello" }).click();
  const toast = page.getByRole("region", { name: /notifications/i }).getByRole("listitem");
  await expect(toast).toContainText("Forbidden");
  await expect(toast).toContainText("You may not disable hello.");
  await expect(row(page, "hello").getByTestId("plugin-state")).toHaveText("Enabled");
});

test("serves the pages of a plugin layer", async ({ page, isMobile }) => {
  await mockPluginsApi(page, [{ id: "hello", name: "Hello", state: "enabled" }]);
  await page.goto("/plugins");

  if (isMobile) await page.getByRole("button", { name: /open/i }).first().click();
  await page.getByRole("navigation", { name: "Dashboard" }).getByRole("link", { name: "Hello" }).click();
  await expect(page).toHaveURL(/\/plugins\/hello$/);
  await expect(page.getByText("Hello from the fixture plugin layer.")).toBeVisible();
});

test("reports a network error and keeps the row", async ({ page }) => {
  await mockPluginsApi(page, [{ id: "hello", name: "Hello", state: "enabled" }]);
  await page.goto("/plugins");
  await expect(row(page, "hello").getByTestId("plugin-state")).toHaveText("Enabled");

  // From now on the API is unreachable: the action and the reload after it both fail.
  await page.route(`${api}**`, route => route.abort("connectionrefused"));
  await page.getByRole("button", { name: "Disable Hello" }).click();
  const toast = page.getByRole("region", { name: /notifications/i }).getByRole("listitem");
  await expect(toast).toContainText("The API is unreachable");
  await expect(row(page, "hello").getByTestId("plugin-state")).toHaveText("Enabled");
});

test("reports a non-problem HTML error and shows the server's state", async ({ page }) => {
  const state = await mockPluginsApi(page, [{ id: "greeter", name: "Greeter", state: "enabled" }]);
  await page.route(`${api}/greeter/disable`, async route => {
    // The proxy gave up, but the server went on: the reload must show what it did.
    state.set("greeter", { id: "greeter", name: "Greeter", state: "waiting", waitingFor: ["Database"] });
    await route.fulfill({ status: 502, contentType: "text/html", body: "<html><h1>Bad gateway</h1></html>" });
  });
  await page.goto("/plugins");

  await page.getByRole("button", { name: "Disable Greeter" }).click();
  const toast = page.getByRole("region", { name: /notifications/i }).getByRole("listitem");
  await expect(toast).toContainText("The API answered with status 502");
  await expect(row(page, "greeter").getByTestId("plugin-state")).toHaveText("Waiting");
});

test("polls while a plugin is starting, and refreshes on demand", async ({ page }) => {
  const state = await mockPluginsApi(page, [{ id: "hello", name: "Hello", state: "enabling" }]);
  await page.goto("/plugins");
  await expect(row(page, "hello").getByTestId("plugin-state")).toHaveText("Starting");

  state.set("hello", { id: "hello", name: "Hello", state: "enabled" });
  await expect(row(page, "hello").getByTestId("plugin-state")).toHaveText("Enabled");

  state.set("hello", { id: "hello", name: "Hello", state: "disabled" });
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(row(page, "hello").getByTestId("plugin-state")).toHaveText("Disabled");
});

test("shows an unavailable page for a disabled plugin's pages", async ({ page }) => {
  await mockPluginsApi(page, [{ id: "hello", name: "Hello", state: "disabled" }]);
  await page.goto("/plugins/hello");

  await expect(page.getByTestId("plugin-unavailable")).toContainText("Hello is not enabled");
  await expect(page.getByText("Hello from the fixture plugin layer.")).toHaveCount(0);
});

test("shows the shell at once on a deep link while the list is slow", async ({ page }) => {
  const { promise: answered, resolve: release } = Promise.withResolvers<void>();
  await page.route(api, async route => {
    await answered;
    await json(route, [{ id: "hello", name: "Hello", state: "enabled" }]);
  });
  await page.goto("/plugins/hello");

  await expect(page.getByRole("status", { name: "Loading the plugin" })).toBeVisible();
  release();
  await expect(page.getByText("Hello from the fixture plugin layer.")).toBeVisible();
});

test("offers both actions for a failure retried automatically", async ({ page }) => {
  const state = await mockPluginsApi(page, [
    { id: "audit", name: "Audit", state: "failed", failure: { reason: "locked", message: "host b holds the lock" } },
  ]);
  await page.route(`${api}/audit/disable`, async route => {
    const disabled: PluginStatus = { id: "audit", name: "Audit", state: "disabled" };
    state.set("audit", disabled);
    await json(route, disabled);
  });
  await page.goto("/plugins");

  await expect(row(page, "audit").getByTestId("plugin-state")).toHaveText("Retried automatically");
  await expect(row(page, "audit").getByTestId("plugin-failure")).toHaveText(
    "Another host is migrating it: host b holds the lock"
  );
  await expect(page.getByRole("button", { name: "Enable Audit" })).toBeVisible();
  await page.getByRole("button", { name: "Disable Audit" }).click();
  await expect(row(page, "audit").getByTestId("plugin-state")).toHaveText("Disabled");
});

test("gates a plugin page that has no dashboard layout", async ({ page }) => {
  await mockPluginsApi(page, [{ id: "hello", name: "Hello", state: "disabled" }]);
  await page.goto("/plugins/hello/bare");

  await expect(page.getByTestId("plugin-unavailable")).toContainText("Hello is not enabled");
  await expect(page.getByText("A bare page of the fixture plugin.")).toHaveCount(0);
});

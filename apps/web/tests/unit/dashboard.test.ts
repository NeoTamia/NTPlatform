import { afterEach, describe, expect, test, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import { mockNuxtImport, mountSuspended } from "@nuxt/test-utils/runtime";
import { NuxtLayout, NuxtPage, UApp } from "#components";
import { useNuxtApp } from "#imports";
import { defineComponent, h } from "vue";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn<(path: string) => Promise<unknown>>() }));
mockNuxtImport("$fetch", () => fetchMock);

const plugins = [
  { id: "hello", name: "Hello", state: "enabled" },
  { id: "greeter", name: "Greeter", state: "waiting", waitingFor: ["Database"], suspendedBy: "postgres" },
  { id: "broken", name: "Broken", state: "failed", failure: { reason: "timeout", message: "No answer after 5s" } },
  { id: "idle", name: "Idle", state: "disabled" },
];

// The app shell, the layout and the page together, as the dashboard renders a route.
const Dashboard = defineComponent({
  render: () => h(UApp, null, { default: () => h(NuxtLayout, null, { default: () => h(NuxtPage) }) }),
});

const mountRoute = async (route: string) => {
  const wrapper = await mountSuspended(Dashboard, { route });
  await flushPromises();
  return wrapper;
};

afterEach(() => {
  fetchMock.mockReset();
  useNuxtApp().$ability.update([{ action: "manage", subject: "all" }]);
});

describe("plugins page", () => {
  test("lists the plugins with their state, failure and missing services", async () => {
    fetchMock.mockResolvedValue(plugins);
    const wrapper = await mountRoute("/plugins");

    expect(fetchMock).toHaveBeenCalledWith("/api/v1/plugins", expect.objectContaining({ method: "GET" }));
    const rows = wrapper.findAll("li[data-plugin]");
    expect(rows.map(row => row.get("[data-testid=plugin-state]").text())).toEqual([
      "Enabled",
      "Waiting",
      "Failed",
      "Disabled",
    ]);
    expect(rows[1]?.get("[data-testid=plugin-waiting]").text()).toContain("Waiting for Database.");
    expect(rows[1]?.text()).toContain("It was running until postgres was disabled.");
    expect(rows[2]?.get("[data-testid=plugin-failure]").text()).toBe("Startup timed out: No answer after 5s");
    expect(wrapper.get("button[aria-label='Disable Hello']").attributes("disabled")).toBeUndefined();
  });

  test("disables the actions CASL denies", async () => {
    useNuxtApp().$ability.update([
      { action: "read", subject: "Plugin" },
      { action: "enable", subject: "Plugin", conditions: { id: "idle" } },
    ]);
    fetchMock.mockResolvedValue(plugins);
    const wrapper = await mountRoute("/plugins");

    expect(wrapper.get("button[aria-label='Disable Hello']").attributes("disabled")).toBeDefined();
    expect(wrapper.get("button[aria-label='Enable Idle']").attributes("disabled")).toBeUndefined();
    expect(wrapper.get("button[aria-label='Enable Broken']").attributes("disabled")).toBeDefined();
  });

  test("hides the list when CASL denies reading plugins", async () => {
    useNuxtApp().$ability.update([]);
    const wrapper = await mountRoute("/plugins");

    expect(wrapper.text()).toContain("You cannot see the plugins");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("shows the problem document when the list fails", async () => {
    fetchMock.mockRejectedValue({
      status: 403,
      data: { type: "forbidden", code: "FORBIDDEN", title: "Forbidden", status: 403, detail: "Missing read Plugin." },
    });
    const wrapper = await mountRoute("/plugins");

    expect(wrapper.text()).toContain("Forbidden");
    expect(wrapper.text()).toContain("Missing read Plugin.");
  });
});

describe("plugin layers", () => {
  test("adds the fixture plugin's page and navigation entry", async () => {
    const wrapper = await mountRoute("/plugins/hello");

    expect(wrapper.text()).toContain("Hello from the fixture plugin layer.");
    expect(wrapper.get("nav[aria-label=Dashboard] a[href='/plugins/hello']").text()).toContain("Hello");
  });
});

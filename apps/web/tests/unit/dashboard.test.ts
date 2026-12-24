import { afterEach, describe, expect, test, vi } from "vitest";
import { flushPromises, type VueWrapper } from "@vue/test-utils";
import { mockNuxtImport, mountSuspended } from "@nuxt/test-utils/runtime";
import { DashboardPage, NuxtLayout, UApp } from "#components";
import { clearNuxtState, useNuxtApp, usePlugins, useRouter, useToast } from "#imports";
import { defineComponent, h } from "vue";

type Handler = (path: string, method: string) => Promise<unknown>;

const { fetchMock } = vi.hoisted(() => ({
  fetchMock: vi.fn<(path: string, options?: { method?: string }) => Promise<unknown>>(),
}));
mockNuxtImport("$fetch", () => fetchMock);

/** Routes the mocked `$fetch` calls to a handler that sees the path and the method. */
const api = (handler: Handler) =>
  fetchMock.mockImplementation((path, options) => handler(path, options?.method ?? "GET"));

/** A promise the test settles by hand, to order responses. */
const deferred = <T>() => {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  return { promise, resolve, reject };
};

const plugins = [
  { id: "hello", name: "Hello", state: "enabled" },
  { id: "greeter", name: "Greeter", state: "waiting", waitingFor: ["Database"], suspendedBy: "postgres" },
  { id: "broken", name: "Broken", state: "failed", failure: { reason: "timeout", message: "No answer after 5s" } },
  { id: "idle", name: "Idle", state: "disabled" },
];

const forbidden = {
  status: 403,
  data: { type: "forbidden", code: "FORBIDDEN", title: "Forbidden", status: 403, detail: "No.", requestId: "7f1c" },
};

// The app shell, the layout and the gated page together, as app.vue renders a route.
const Dashboard = defineComponent({
  render: () => h(UApp, null, { default: () => h(NuxtLayout, null, { default: () => h(DashboardPage) }) }),
});

const mounted: VueWrapper[] = [];
const mountRoute = async (route: string) => {
  const wrapper = await mountSuspended(Dashboard, { route });
  mounted.push(wrapper);
  await flushPromises();
  return wrapper;
};

const stateOf = (wrapper: VueWrapper, id: string) =>
  wrapper.get(`li[data-plugin=${id}] [data-testid=plugin-state]`).text();
const button = (wrapper: VueWrapper, label: string) => wrapper.get(`button[aria-label='${label}']`);
const toasts = () => document.body.textContent ?? "";

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount();
  fetchMock.mockReset();
  useToast().clear();
  // Only the dashboard state: Nuxt UI keeps its toasts in useState too.
  clearNuxtState(key => key.startsWith("ntplatform:"));
  useNuxtApp().$ability.update([{ action: "manage", subject: "all" }]);
});

describe("plugins page", () => {
  test("lists the plugins with their state, failure and missing services", async () => {
    api(async () => plugins);
    const wrapper = await mountRoute("/plugins");

    expect(fetchMock).toHaveBeenCalledWith("/api/v1/plugins", expect.objectContaining({ method: "GET" }));
    expect(wrapper.findAll("li[data-plugin] [data-testid=plugin-state]").map(badge => badge.text())).toEqual([
      "Enabled",
      "Waiting",
      "Failed",
      "Disabled",
    ]);
    const greeter = wrapper.get("li[data-plugin=greeter]");
    expect(greeter.get("[data-testid=plugin-waiting]").text()).toContain("Waiting for Database.");
    expect(greeter.text()).toContain("It was running until postgres was disabled.");
    expect(wrapper.get("li[data-plugin=broken] [data-testid=plugin-failure]").text()).toBe(
      "Startup timed out: No answer after 5s"
    );
  });

  test("marks the actions CASL denies, and ignores clicks on them", async () => {
    useNuxtApp().$ability.update([
      { action: "read", subject: "Plugin" },
      { action: "enable", subject: "Plugin", conditions: { id: "idle" } },
    ]);
    api(async () => plugins);
    const wrapper = await mountRoute("/plugins");

    expect(button(wrapper, "Disable Hello").attributes("aria-disabled")).toBe("true");
    expect(button(wrapper, "Enable Broken").attributes("aria-disabled")).toBe("true");
    expect(button(wrapper, "Enable Idle").attributes("aria-disabled")).toBeUndefined();
    await button(wrapper, "Disable Hello").trigger("click");
    await flushPromises();
    expect(fetchMock).not.toHaveBeenCalledWith("/api/v1/plugins/hello/disable", expect.anything());
  });

  test("hides the list without the read right, and loads it once the right arrives", async () => {
    useNuxtApp().$ability.update([]);
    api(async () => plugins);
    const wrapper = await mountRoute("/plugins");

    expect(wrapper.text()).toContain("You cannot see the plugins");
    expect(fetchMock).not.toHaveBeenCalled();

    useNuxtApp().$ability.update([{ action: "read", subject: "Plugin" }]);
    await flushPromises();
    expect(stateOf(wrapper, "hello")).toBe("Enabled");
  });

  test("announces the loading state", async () => {
    const list = deferred<unknown>();
    api(async () => list.promise);
    const wrapper = await mountRoute("/plugins");

    expect(wrapper.get("[role=status]").attributes("aria-label")).toBe("Loading plugins");
    list.resolve(plugins);
    await flushPromises();
    expect(wrapper.find("[role=status]").exists()).toBe(false);
  });

  test("shows the problem document when the first list fails", async () => {
    api(async () => Promise.reject(forbidden));
    const wrapper = await mountRoute("/plugins");

    expect(wrapper.text()).toContain("Forbidden");
    expect(wrapper.text()).toContain("No. · Request ID: 7f1c");
  });

  test("keeps the newest list when list responses arrive out of order", async () => {
    let lists = 0;
    const answers = {
      a: deferred<unknown>(),
      b: deferred<unknown>(),
      first: deferred<unknown>(),
      second: deferred<unknown>(),
    };
    api(async (path, method) => {
      if (method === "POST") return path.includes("/a/") ? answers.a.promise : answers.b.promise;
      lists += 1;
      if (lists === 1)
        return [
          { id: "a", name: "A", state: "disabled" },
          { id: "b", name: "B", state: "disabled" },
        ];
      return lists === 2 ? answers.first.promise : answers.second.promise;
    });
    const wrapper = await mountRoute("/plugins");

    await button(wrapper, "Enable A").trigger("click");
    await button(wrapper, "Enable B").trigger("click");
    expect(stateOf(wrapper, "a")).toBe("Starting");
    expect(stateOf(wrapper, "b")).toBe("Starting");

    answers.a.resolve({ id: "a", name: "A", state: "enabled" });
    await flushPromises();
    answers.b.resolve({ id: "b", name: "B", state: "enabled" });
    await flushPromises();
    // The newer list answers first; the older one, taken while B was still starting, is stale.
    answers.second.resolve([
      { id: "a", name: "A", state: "enabled" },
      { id: "b", name: "B", state: "enabled" },
    ]);
    await flushPromises();
    answers.first.resolve([
      { id: "a", name: "A", state: "enabled" },
      { id: "b", name: "B", state: "enabling" },
    ]);
    await flushPromises();

    expect(stateOf(wrapper, "a")).toBe("Enabled");
    expect(stateOf(wrapper, "b")).toBe("Enabled");
  });

  test("after a failed action, shows the server's state rather than the old snapshot", async () => {
    let lists = 0;
    api(async (_path, method) => {
      if (method === "POST") return Promise.reject({ status: 503, data: "<html>Service Unavailable</html>" });
      lists += 1;
      return [{ id: "greeter", name: "Greeter", state: lists === 1 ? "enabled" : "waiting", waitingFor: ["Db"] }];
    });
    const wrapper = await mountRoute("/plugins");

    await button(wrapper, "Disable Greeter").trigger("click");
    await flushPromises();

    expect(toasts()).toContain("The API answered with status 503");
    expect(stateOf(wrapper, "greeter")).toBe("Waiting");
  });

  test("after a failed action, restores the row when the list cannot be loaded either", async () => {
    let lists = 0;
    api(async (_path, method) => {
      if (method === "POST") return Promise.reject(forbidden);
      lists += 1;
      return lists === 1 ? [{ id: "hello", name: "Hello", state: "enabled" }] : Promise.reject({ data: undefined });
    });
    const wrapper = await mountRoute("/plugins");

    await button(wrapper, "Disable Hello").trigger("click");
    await flushPromises();

    expect(toasts()).toContain("Forbidden");
    expect(toasts()).toContain("No. · Request ID: 7f1c");
    expect(stateOf(wrapper, "hello")).toBe("Enabled");
  });

  test("keeps the list and reports it when the refresh after an action fails", async () => {
    let lists = 0;
    api(async (_path, method) => {
      if (method === "POST") return { id: "idle", name: "Idle", state: "enabled" };
      lists += 1;
      return lists === 1 ? [{ id: "idle", name: "Idle", state: "disabled" }] : Promise.reject({ data: undefined });
    });
    const wrapper = await mountRoute("/plugins");

    await button(wrapper, "Enable Idle").trigger("click");
    await flushPromises();

    expect(stateOf(wrapper, "idle")).toBe("Enabled");
    expect(toasts()).toContain("Could not refresh the plugins");
  });
});

describe("plugin layers", () => {
  test("serve the fixture plugin's page and navigation entry while it is enabled", async () => {
    api(async () => plugins);
    const wrapper = await mountRoute("/plugins/hello");

    expect(wrapper.text()).toContain("Hello from the fixture plugin layer.");
    expect(wrapper.get("nav[aria-label=Dashboard] a[href='/plugins/hello']").text()).toContain("Hello");
    expect(wrapper.findAll("nav").length).toBe(1);
  });

  test("show an unavailable page and no navigation entry while the plugin is not enabled", async () => {
    api(async () => [{ id: "hello", name: "Hello", state: "disabled" }]);
    const wrapper = await mountRoute("/plugins/hello");

    expect(wrapper.get("[data-testid=plugin-unavailable]").text()).toContain("Hello is not enabled");
    expect(wrapper.text()).not.toContain("Hello from the fixture plugin layer.");
    expect(wrapper.find("a[href='/plugins/hello']").exists()).toBe(false);
  });

  test("show an unavailable page for a plugin the host does not have", async () => {
    api(async () => []);
    const wrapper = await mountRoute("/plugins/hello");

    expect(wrapper.get("[data-testid=plugin-unavailable]").text()).toContain('No plugin "hello" is installed');
  });

  test("hide plugin pages and entries without the read right", async () => {
    useNuxtApp().$ability.update([]);
    api(async () => plugins);
    const wrapper = await mountRoute("/plugins/hello");

    expect(wrapper.get("[data-testid=plugin-unavailable]").text()).toContain("You cannot see this plugin");
    expect(wrapper.find("a[href='/plugins/hello']").exists()).toBe(false);
  });
});

describe("review follow-ups", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("gives the admin client a timeout", async () => {
    api(async () => plugins);
    await mountRoute("/plugins");

    expect(fetchMock).toHaveBeenCalledWith("/api/v1/plugins", expect.objectContaining({ timeout: 10_000 }));
  });

  test("renders the shell and a loading state on a deep link while the list is slow", async () => {
    const list = deferred<unknown>();
    api(async () => list.promise);
    const wrapper = await mountRoute("/plugins/hello");

    expect(wrapper.find("nav[aria-label=Dashboard]").exists()).toBe(true);
    expect(wrapper.get("[role=status]").attributes("aria-label")).toBe("Loading the plugin");
    list.resolve(plugins);
    await flushPromises();
    expect(wrapper.text()).toContain("Hello from the fixture plugin layer.");
  });

  test("stamps the plugin owner on its routes", () => {
    const route = useRouter()
      .getRoutes()
      .find(candidate => candidate.path === "/plugins/hello");

    expect(route?.meta.ntplatformPlugin).toBe("hello");
  });

  // Fake timers go in after mounting (a navigation under fake timers never settles); the next list
  // then brings the transient state, so the poll is scheduled on the fake clock.
  test("opens a plugin page once a poll sees the plugin enabled", async () => {
    let state = "";
    api(async () => (state === "" ? [] : [{ id: "hello", name: "Hello", state }]));
    const wrapper = await mountRoute("/plugins/hello");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    state = "enabling";
    await usePlugins().load();
    await flushPromises();
    expect(wrapper.get("[data-testid=plugin-unavailable]").text()).toContain("Hello is not enabled");

    state = "enabled";
    await vi.advanceTimersByTimeAsync(1000);
    await flushPromises();
    expect(wrapper.text()).toContain("Hello from the fixture plugin layer.");
  });

  test("stops polling once the layout is gone, even with a poll in flight", async () => {
    let lists = 0;
    const inFlight = deferred<unknown>();
    api(async () => {
      lists += 1;
      if (lists === 1) return [];
      return lists === 2 ? [{ id: "hello", name: "Hello", state: "enabling" }] : inFlight.promise;
    });
    const wrapper = await mountRoute("/plugins");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await usePlugins().load();
    await vi.advanceTimersByTimeAsync(1000);
    expect(lists).toBe(3);

    wrapper.unmount();
    mounted.splice(mounted.indexOf(wrapper), 1);
    inFlight.resolve([{ id: "hello", name: "Hello", state: "enabling" }]);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(lists).toBe(3);
  });

  test("stops polling when the read right goes", async () => {
    let lists = 0;
    api(async () => {
      lists += 1;
      return lists === 1 ? [] : [{ id: "hello", name: "Hello", state: "waiting", waitingFor: ["Db"] }];
    });
    await mountRoute("/plugins");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await usePlugins().load();
    useNuxtApp().$ability.update([]);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(lists).toBe(2);
  });

  test("reloads silently when coming back to the Plugins page", async () => {
    api(async () => plugins);
    const first = await mountRoute("/plugins");
    first.unmount();
    mounted.splice(mounted.indexOf(first), 1);
    const calls = fetchMock.mock.calls.length;

    await mountRoute("/plugins");
    expect(fetchMock.mock.calls.length).toBe(calls + 1);
  });

  test("restores the row before reloading after a failed action", async () => {
    let lists = 0;
    const reload = deferred<unknown>();
    api(async (_path, method) => {
      if (method === "POST") return Promise.reject(forbidden);
      lists += 1;
      return lists === 1 ? [{ id: "hello", name: "Hello", state: "enabled" }] : reload.promise;
    });
    const wrapper = await mountRoute("/plugins");

    await button(wrapper, "Disable Hello").trigger("click");
    await flushPromises();
    // The reload is still pending: the row must not offer "Enable" on a plugin still enabled.
    expect(stateOf(wrapper, "hello")).toBe("Enabled");
    expect(wrapper.find("button[aria-label='Enable Hello']").exists()).toBe(false);
    reload.resolve([{ id: "hello", name: "Hello", state: "enabled" }]);
    await flushPromises();
  });

  test("checks the read right on each plugin for its page and its entry", async () => {
    useNuxtApp().$ability.update([{ action: "read", subject: "Plugin", conditions: { id: "other" } }]);
    api(async () => plugins);
    const wrapper = await mountRoute("/plugins/hello");

    expect(wrapper.get("[data-testid=plugin-unavailable]").text()).toContain("You cannot see this plugin");
    expect(wrapper.find("a[href='/plugins/hello']").exists()).toBe(false);
  });

  test("shows failures the host retries as a retry, not an error", async () => {
    api(async (_path, method) =>
      method === "POST"
        ? { id: "db", name: "Db", state: "failed", failure: { reason: "pending", message: "still migrating" } }
        : [
            { id: "audit", name: "Audit", state: "failed", failure: { reason: "locked", message: "host b holds it" } },
            { id: "db", name: "Db", state: "disabled" },
          ]
    );
    const wrapper = await mountRoute("/plugins");

    expect(stateOf(wrapper, "audit")).toBe("Retried at the next start");
    // Retry now, or stop it from being retried.
    expect(wrapper.find("button[aria-label='Enable Audit']").exists()).toBe(true);
    expect(wrapper.find("button[aria-label='Disable Audit']").exists()).toBe(true);
    const failure = wrapper.get("li[data-plugin=audit] [data-testid=plugin-failure]");
    expect(failure.text()).toBe("Another host is migrating it: host b holds it");
    expect(failure.classes()).not.toContain("text-error");

    await button(wrapper, "Enable Db").trigger("click");
    await flushPromises();
    expect(toasts()).toContain("Db will be retried at the next start");
    expect(toasts()).not.toContain("Db failed to start");
  });

  test("gates a plugin page without the dashboard layout", async () => {
    api(async () => [{ id: "hello", name: "Hello", state: "disabled" }]);
    const wrapper = await mountRoute("/plugins/hello/bare");

    expect(wrapper.get("[data-testid=plugin-unavailable]").text()).toContain("Hello is not enabled");
    expect(wrapper.text()).not.toContain("A bare page of the fixture plugin.");
  });

  test("names unnamed plugin routes and stamps their build name", () => {
    for (const route of useRouter()
      .getRoutes()
      .filter(candidate => candidate.meta.ntplatformPlugin === "hello")) {
      expect(route.name).toBeDefined();
      expect(route.meta.ntplatformName).toBe(route.name);
    }
  });

  test("sends a failed request once", async () => {
    api(async () => plugins);
    await mountRoute("/plugins");

    expect(fetchMock).toHaveBeenCalledWith("/api/v1/plugins", expect.objectContaining({ retry: 0 }));
  });

  test("keeps the Refresh button still during a poll", async () => {
    let lists = 0;
    const poll = deferred<unknown>();
    api(async () => {
      lists += 1;
      if (lists === 1) return [];
      return lists === 2 ? [{ id: "hello", name: "Hello", state: "enabling" }] : poll.promise;
    });
    const wrapper = await mountRoute("/plugins");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await usePlugins().load({ silent: true });
    await vi.advanceTimersByTimeAsync(1000);
    expect(lists).toBe(3);

    const refresh = wrapper.findAll("button").find(candidate => candidate.text() === "Refresh");
    expect(refresh?.attributes("disabled")).toBeUndefined();
    poll.resolve([{ id: "hello", name: "Hello", state: "enabled" }]);
    await flushPromises();
  });

  test("restarts the polling from the first delay when a state changes", async () => {
    let lists = 0;
    api(async () => {
      lists += 1;
      if (lists === 1) return [];
      // The second poll sees a change (enabling, then migrating): the next one comes 1 s later.
      return [{ id: "hello", name: "Hello", state: lists <= 3 ? "enabling" : "migrating" }];
    });
    await mountRoute("/plugins");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await usePlugins().load({ silent: true });
    await vi.advanceTimersByTimeAsync(1000);
    expect(lists).toBe(3);
    await vi.advanceTimersByTimeAsync(2000);
    expect(lists).toBe(4);
    await vi.advanceTimersByTimeAsync(1000);
    expect(lists).toBe(5);
  });
});

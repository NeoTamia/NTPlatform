import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { flushPromises, type VueWrapper } from "@vue/test-utils";
import { mountSuspended } from "@nuxt/test-utils/runtime";
import { DashboardPage, NuxtLayout, UApp } from "#components";
import { clearNuxtState, useNuxtApp, usePlugins, useRouter, useRuntimeConfig, useToast } from "#imports";
import { defineComponent, h } from "vue";

type Handler = (path: string, method: string) => Promise<unknown>;

/** What the mocked API answers instead of a body: an HTTP error, or no answer at all (status 0). */
class Failure {
  constructor(
    readonly status: number,
    readonly body?: unknown
  ) {}
}

const { fetchMock, failuresMock } = vi.hoisted(() => ({
  fetchMock: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
  // The packages the host could not load: a request of their own, kept out of `fetchMock`, so that
  // the tests of the plugin list count only its requests.
  failuresMock: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
}));
const loadFailuresPath = "/api/v1/plugin-load-failures";
// The Eden client calls the global `fetch` at each request.
vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
  (new URL(url).pathname === loadFailuresPath ? failuresMock : fetchMock)(url, init)
);

/** The response the API sends for a handler's answer, or the rejection of a request it never answers. */
const respond = async (answer: Promise<unknown>): Promise<Response> => {
  try {
    return Response.json(await answer);
  } catch (failure) {
    if (!(failure instanceof Failure)) throw failure;
    if (failure.status === 0) throw new TypeError("Failed to fetch", { cause: failure });
    return typeof failure.body === "string"
      ? new Response(failure.body, { status: failure.status, headers: { "content-type": "text/html" } })
      : Response.json(failure.body, {
          status: failure.status,
          headers: { "content-type": "application/problem+json" },
        });
  }
};

/** Routes the mocked `fetch` calls to a handler that sees the path and the method. */
const api = (handler: Handler) =>
  fetchMock.mockImplementation((url, init) => respond(handler(new URL(url).pathname, init?.method ?? "GET")));

/** What the host answers for the packages it could not load: none by default. */
const loadFailures = (answer: () => Promise<unknown>) => failuresMock.mockImplementation(() => respond(answer()));

/** The requests sent so far, as `METHOD /path`. */
const requests = () => fetchMock.mock.calls.map(([url, init]) => `${init?.method ?? "GET"} ${new URL(url).pathname}`);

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

const forbidden = new Failure(403, {
  type: "forbidden",
  code: "FORBIDDEN",
  title: "Forbidden",
  status: 403,
  detail: "No.",
  requestId: "7f1c",
});
const unreachable = new Failure(0);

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

beforeEach(() => {
  loadFailures(async () => []);
});

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount();
  fetchMock.mockReset();
  failuresMock.mockReset();
  useToast().clear();
  // Only the dashboard state: Nuxt UI keeps its toasts in useState too.
  clearNuxtState(key => key.startsWith("ntplatform:"));
  useNuxtApp().$ability.update([{ action: "manage", subject: "all" }]);
});

describe("plugins page", () => {
  test("lists the plugins with their state, failure and missing services", async () => {
    api(async () => plugins);
    const wrapper = await mountRoute("/plugins");

    expect(requests()).toEqual(["GET /api/v1/plugins"]);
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

  test("shows the host's failure message, never the plugin text an older host serves", async () => {
    const secret = "/run/secrets/token-XYZ";
    // A host from before `errorType` put what the plugin threw in the message of these reasons.
    let failed: { id: string; name: string; state: string; failure: Record<string, string> } = {
      id: "leaky",
      name: "Leaky",
      state: "failed",
      failure: { reason: "error", message: secret },
    };
    const recent = {
      id: "recent",
      name: "Recent",
      state: "failed",
      failure: {
        reason: "migration",
        message: "migrations failed (42704)",
        hostMessage: true,
        errorType: "MigrationFailed",
      },
    };
    api(async (_path, method) => {
      if (method !== "POST") return [failed, recent];
      failed = { ...failed, failure: { reason: "migration", message: secret } };
      return failed;
    });
    const wrapper = await mountRoute("/plugins");
    expect(wrapper.get("li[data-plugin=leaky] [data-testid=plugin-failure]").text()).toBe("Startup error");
    expect(wrapper.get("li[data-plugin=recent] [data-testid=plugin-failure]").text()).toBe(
      "Migration failed: migrations failed (42704)"
    );

    await button(wrapper, "Enable Leaky").trigger("click");
    await flushPromises();
    expect(wrapper.get("li[data-plugin=leaky] [data-testid=plugin-failure]").text()).toBe("Migration failed");
    // The toasts as the page asked for them: their rendering depends on the toaster being mounted.
    const toasted = useToast().toasts.value.map(({ title, description }) => ({ title, description }));
    expect(toasted).toEqual([{ title: "Leaky failed to start", description: "Migration failed" }]);
    expect(wrapper.html()).not.toContain(secret);
  });

  test("shows the API versions a plugin mounted, and flags the deprecated ones", async () => {
    const since = "2026-01-01T00:00:00.000Z";
    api(async () => [
      {
        id: "hello",
        name: "Hello",
        state: "enabled",
        versions: [
          { version: 1, deprecated: { since, sunset: "2000-01-01T00:00:00.000Z" } },
          { version: 2, deprecated: { since, sunset: "2999-03-01T00:00:00.000Z", link: "https://docs.example/v2" } },
          { version: 3, deprecated: { since: "2999-01-01T00:00:00.000Z" } },
          { version: 4 },
        ],
      },
      { id: "idle", name: "Idle", state: "disabled" },
    ]);
    const wrapper = await mountRoute("/plugins");

    const badges = wrapper.findAll("li[data-plugin=hello] [data-testid=plugin-versions] [data-version]");
    expect(badges.map(badge => [badge.attributes("data-status"), badge.text()])).toEqual([
      ["sunset", "v1 past its sunset (Jan 1, 2000)"],
      ["deprecated", "v2 deprecated, sunset Mar 1, 2999"],
      ["scheduled", "v3 deprecated from Jan 1, 2999"],
      ["live", "v4"],
    ]);
    const link = wrapper.get("li[data-plugin=hello] a[data-version-link=v2]");
    expect(link.attributes("href")).toBe("https://docs.example/v2");
    expect(link.attributes("target")).toBe("_blank");
    expect(wrapper.findAll("li[data-plugin=hello] a[data-version-link]")).toHaveLength(1);
    expect(wrapper.find("li[data-plugin=idle] [data-testid=plugin-versions]").exists()).toBe(false);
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
    expect(requests()).not.toContain("POST /api/v1/plugins/hello/disable");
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
      if (method === "POST") return Promise.reject(new Failure(503, "<html>Service Unavailable</html>"));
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
      return lists === 1 ? [{ id: "hello", name: "Hello", state: "enabled" }] : Promise.reject(unreachable);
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
      return lists === 1 ? [{ id: "idle", name: "Idle", state: "disabled" }] : Promise.reject(unreachable);
    });
    const wrapper = await mountRoute("/plugins");

    await button(wrapper, "Enable Idle").trigger("click");
    await flushPromises();

    expect(stateOf(wrapper, "idle")).toBe("Enabled");
    expect(toasts()).toContain("Could not refresh the plugins");
  });
});

const section = (wrapper: VueWrapper) => wrapper.find("[data-testid=plugin-load-failures]");

describe("packages not loaded", () => {
  const failures = [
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
  ];

  test("lists the packages the host could not load, under the plugins", async () => {
    api(async () => plugins);
    loadFailures(async () => failures);
    const wrapper = await mountRoute("/plugins");

    expect(failuresMock).toHaveBeenCalledTimes(1);
    // The section is named by its heading: a name on the list too would be read twice.
    expect(section(wrapper).attributes("aria-labelledby")).toBe("plugin-load-failures-title");
    expect(section(wrapper).get("ul").attributes("aria-label")).toBeUndefined();
    const rows = section(wrapper).findAll("li[data-package]");
    expect(rows.map(row => row.attributes("data-package"))).toEqual(["@acme/broken", "stranger"]);
    expect(rows.map(row => row.get("[data-testid=plugin-load-error]").text())).toEqual([
      "Invalid manifest",
      "Not on the allowlist",
    ]);
    expect(rows[1]?.get("[data-testid=plugin-load-message]").text()).toBe(
      'Plugin "stranger" is not on the allowlist: its code was not run'
    );
    expect(rows[1]?.get("time").attributes("datetime")).toBe("2026-12-01T10:00:00.000Z");
    expect(rows[0]?.text()).toContain("Plugins directory");
  });

  test("tells the new files of an installed plugin apart from a package that never loaded", async () => {
    api(async () => plugins);
    loadFailures(async () => [
      ...failures,
      {
        source: "directory",
        package: "hello",
        pluginId: "hello",
        // A file of the running plugin saved with an error: not a ReplaceFailed, still installed.
        error: "ImportFailed",
        installed: true,
        message: "Cannot import the plugin module (SyntaxError)",
        since: "2026-12-02T10:00:00.000Z",
      },
    ]);
    const wrapper = await mountRoute("/plugins");
    // The list is what the host saw last, not necessarily what is on disk now.
    expect(section(wrapper).text()).toContain("The last time the host tried to load these packages, it failed.");
    expect(section(wrapper).text()).not.toContain("as they are on disk");
    expect(section(wrapper).text()).not.toContain("did not become plugins");
    const notes = section(wrapper).findAll("[data-testid=plugin-load-upgrade]");
    expect(notes.map(note => note.element.closest("li")?.getAttribute("data-package"))).toEqual(["hello"]);
    const tones = section(wrapper)
      .findAll("[data-testid=plugin-load-error]")
      .map(badge => (badge.classes().some(name => name.includes("warning")) ? "warning" : "error"));
    expect(tones).toEqual(["error", "error", "warning"]);
  });

  test("lists two packages of the same name, installed from different paths", async () => {
    const warn = vi.spyOn(console, "warn");
    api(async () => plugins);
    const notes = {
      source: "path",
      package: "notes",
      error: "NotAllowed",
      installed: false,
      message: "x",
      since: failures[0]?.since,
    };
    const other = { ...notes, source: "directory", package: "other", message: "o" };
    loadFailures(async () => [notes, other]);
    const wrapper = await mountRoute("/plugins");
    const messages = () =>
      section(wrapper)
        .findAll("[data-testid=plugin-load-message]")
        .map(row => row.text());
    expect(messages()).toEqual(["x", "o"]);
    // Vue matches rows by key when neither end of the list stays in place.
    loadFailures(async () => [other, { ...notes, message: "y" }, { ...notes, message: "z" }]);
    await wrapper
      .findAll("button")
      .find(candidate => candidate.text() === "Refresh")
      ?.trigger("click");
    await flushPromises();
    expect(messages()).toEqual(["o", "y", "z"]);
    expect(warn.mock.calls.flat().join(" ")).not.toContain("Duplicate keys");
    warn.mockRestore();
  });

  test("shows them even when no plugin loaded", async () => {
    api(async () => []);
    loadFailures(async () => failures);
    const wrapper = await mountRoute("/plugins");
    expect(wrapper.text()).toContain("No plugin installed");
    expect(section(wrapper).findAll("li[data-package]")).toHaveLength(2);
  });

  test("shows nothing when every package loaded", async () => {
    api(async () => plugins);
    const wrapper = await mountRoute("/plugins");
    expect(failuresMock).toHaveBeenCalledTimes(1);
    expect(section(wrapper).exists()).toBe(false);
    expect(wrapper.text()).not.toContain("Packages not loaded");
  });

  test("shows nothing, and no error, when the host cannot answer them", async () => {
    const answers = [
      // A host older than the route.
      () => Promise.reject(new Failure(404, { type: "about:blank", title: "Not Found", status: 404 })),
      () => Promise.reject(forbidden),
      () => Promise.reject(unreachable),
      // Another version of the contract.
      async () => [{ ...failures[0], error: "SomethingNew" }],
    ];
    for (const answer of answers) {
      api(async () => plugins);
      loadFailures(answer);
      // oxlint-disable-next-line no-await-in-loop -- one page at a time, each with its own answer
      const wrapper = await mountRoute("/plugins");
      expect(section(wrapper).exists()).toBe(false);
      expect(wrapper.findAll("li[data-plugin]")).toHaveLength(plugins.length);
      expect(toasts()).not.toContain("Not Found");
      wrapper.unmount();
      mounted.splice(mounted.indexOf(wrapper), 1);
      clearNuxtState(key => key.startsWith("ntplatform:"));
    }
  });

  test("reloads them with the plugins on Refresh, and drops the ones fixed since", async () => {
    api(async () => plugins);
    loadFailures(async () => failures);
    const wrapper = await mountRoute("/plugins");
    expect(section(wrapper).findAll("li[data-package]")).toHaveLength(2);

    loadFailures(async () => failures.slice(1));
    const refresh = wrapper.findAll("button").find(candidate => candidate.text() === "Refresh");
    await refresh?.trigger("click");
    await flushPromises();
    expect(failuresMock).toHaveBeenCalledTimes(2);
    expect(
      section(wrapper)
        .findAll("li[data-package]")
        .map(row => row.attributes("data-package"))
    ).toEqual(["stranger"]);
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
    const timeout = vi.spyOn(AbortSignal, "timeout");
    api(async () => plugins);
    await mountRoute("/plugins");

    expect(timeout).toHaveBeenCalledWith(10_000);
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    timeout.mockRestore();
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

    expect(stateOf(wrapper, "audit")).toBe("Retried automatically");
    // Retry now, or stop it from being retried.
    expect(wrapper.find("button[aria-label='Enable Audit']").exists()).toBe(true);
    expect(wrapper.find("button[aria-label='Disable Audit']").exists()).toBe(true);
    const failure = wrapper.get("li[data-plugin=audit] [data-testid=plugin-failure]");
    expect(failure.text()).toBe("Another host is migrating it: host b holds it");
    expect(failure.classes()).not.toContain("text-error");

    await button(wrapper, "Enable Db").trigger("click");
    await flushPromises();
    expect(toasts()).toContain("Db will be retried automatically");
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
    api(async () => Promise.reject(new Failure(503, { title: "Service Unavailable", status: 503 })));
    const wrapper = await mountRoute("/plugins");

    expect(wrapper.text()).toContain("Service Unavailable");
    expect(requests()).toEqual(["GET /api/v1/plugins"]);
  });

  test("calls the page's origin when the API base URL is relative", async () => {
    const config = useRuntimeConfig().public;
    const configured = config.apiBaseUrl;
    config.apiBaseUrl = "";
    try {
      api(async () => plugins);
      await mountRoute("/plugins");

      expect(fetchMock.mock.calls[0]?.[0]).toBe(`${window.location.origin}/api/v1/plugins`);
    } finally {
      config.apiBaseUrl = configured;
    }
  });

  test("sends the admin API's accept header", async () => {
    api(async () => plugins);
    await mountRoute("/plugins");

    const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(headers.get("accept")).toBe("application/json, application/problem+json");
  });

  test("reports an answer that does not match the contract", async () => {
    api(async () => [{ id: "hello", name: "Hello", state: "sleeping" }]);
    const wrapper = await mountRoute("/plugins");

    expect(wrapper.text()).toContain("The API returned an unexpected response");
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

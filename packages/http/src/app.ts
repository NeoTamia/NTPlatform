/**
 * The host's Elysia app: health, the admin API and the plugin gate.
 *
 * Plugin routes are not Elysia routes: a single route, `/api/plugins/:id/*`, looks up what the
 * plugin mounted through `Http` and forwards the request to it. Routes therefore come and go with
 * the plugin's lifecycle, while the app itself never changes.
 *
 * @module
 */
import { cors } from "@elysia/cors";
import {
  PluginIdParamsStandard,
  type ApiVersion,
  type PluginLoadError,
  type PluginLoadFailure,
  type PluginStatus,
} from "@neotamia/ntplatform-contracts";
import { PluginManager, UnknownPlugin, errorType, type PluginStatus as ManagerStatus } from "@neotamia/ntplatform-core";
import { isPluginId } from "@neotamia/ntplatform-sdk";
import { pluginSubject, type PlatformAbility } from "@neotamia/ntplatform-sdk/abilities";
import {
  makeRunner,
  problemErrors,
  requestIdOf,
  type Deprecation,
  type Principal,
} from "@neotamia/ntplatform-sdk/http";
import { Cause, Data, Effect, type ManagedRuntime } from "effect";
import { Elysia } from "elysia";
import { Forbidden, RequestAbilities, authorize, mayActOnAnyPlugin } from "./abilities";
import { log as defaultLog, type Log } from "./logger";
import { MountClosed, type MountedVersion, type PluginRoutes } from "./routes";

/** The plugin is off: disabled, or registered and never enabled. */
export class PluginDisabled extends Data.TaggedError("PluginDisabled")<{}> {}
/** The plugin waits for services; which ones stays in the admin API. */
export class PluginWaiting extends Data.TaggedError("PluginWaiting")<{}> {}
/** The plugin is migrating or enabling; the client should retry. */
export class PluginStarting extends Data.TaggedError("PluginStarting")<{}> {}
/** The plugin failed. Why stays in the admin API: it may name internal resources. */
export class PluginFailed extends Data.TaggedError("PluginFailed")<{}> {}
/** The plugin is enabled but did not mount this version. */
export class UnknownApiVersion extends Data.TaggedError("UnknownApiVersion")<{
  readonly available: readonly number[];
}> {}
/** The version passed its sunset date. */
export class ApiVersionSunset extends Data.TaggedError("ApiVersionSunset")<{
  readonly sunset: Date;
  /** Where the next live version serves the same path. */
  readonly successor: string | undefined;
}> {}
/** The plugin was being disabled or replaced while the request reached it; the client should retry. */
export class PluginStopping extends Data.TaggedError("PluginStopping")<{}> {}
/** The host loads no plugin from packages: nothing can load a plugin's code again. */
export class ReloadUnavailable extends Data.TaggedError("ReloadUnavailable")<{}> {}
/** The plugin was not installed from a package (the host's code registered it): it has no code to load again. */
export class PluginNotReloadable extends Data.TaggedError("PluginNotReloadable")<{}> {}
/**
 * The plugin's code could not be loaded again, or its new version did not start. `description` is
 * the host's text, as `/api/v1/plugin-load-failures` writes it, never the plugin's own.
 */
export class PluginReloadFailed extends Data.TaggedError("PluginReloadFailed")<{
  /** The loader's error. */
  readonly error: PluginLoadError;
  readonly description: string;
}> {}

/**
 * A route that a service of the host serves next to the admin API, such as the endpoints of an
 * authentication backend (`/api/auth/*`). It gets the request as the client sent it, body
 * unread, and its answer goes out with the host's CORS and `x-request-id` headers.
 */
export interface HostRoute {
  /** An Elysia path, such as `/api/auth/*`. Never under `/api/v1` or `/api/plugins`. */
  readonly path: string;
  readonly handle: (request: Request, context: HostRouteContext) => Response | Promise<Response>;
}

/** What the host knows about a request it hands a host route. */
export interface HostRouteContext {
  /** The one the host answers with, in `x-request-id`: for problem documents. */
  readonly requestId: string;
  /**
   * Address of the socket's peer: the client, or the reverse proxy in front of the host. Undefined
   * when the request did not come through a listener (`app.handle` in tests).
   */
  readonly socketAddress: string | undefined;
}

export interface HttpAppOptions {
  /** Provides the plugin manager and the authorization port. */
  readonly runtime: ManagedRuntime.ManagedRuntime<PluginManager | RequestAbilities, never>;
  /** What plugins mounted, from the same `makePluginRoutes()` as the `Http` service. */
  readonly routes: PluginRoutes;
  readonly corsOrigins?: readonly (string | RegExp)[];
  /**
   * Lets the `corsOrigins` send credentialed requests (cookies): what an authentication backend
   * with cookie sessions needs for a dashboard on another origin. Off by default.
   */
  readonly corsCredentials?: boolean;
  /** Readiness of what the host depends on (database, ...). Defaults to always ready. */
  readonly isReady?: () => Promise<boolean>;
  /** `Retry-After` of a plugin that is starting, in seconds. Defaults to 5. */
  readonly retryAfterSeconds?: number;
  readonly log?: Log;
  /** Current time, for sunsets. Defaults to the clock. */
  readonly now?: () => Date;
  /**
   * The packages the plugin loader could not load, as `describeLoadFailures` turns its `failures`
   * into the contract. Without it, `/api/v1/plugin-load-failures` answers an empty list.
   */
  readonly loadFailures?: Effect.Effect<readonly PluginLoadFailure[]>;
  /**
   * Loads the code of a plugin the loader installed again and swaps it in: the loader's `upgrade`,
   * its failures described by `describeReloadFailure`. Without it, `POST /api/v1/plugins/:id/reload`
   * answers 501 `RELOAD_UNAVAILABLE`.
   */
  readonly reloadPlugin?: (id: string) => Effect.Effect<ManagerStatus, PluginNotReloadable | PluginReloadFailed>;
  /** Routes of the host's own services (an authentication backend's endpoints). */
  readonly hostRoutes?: readonly HostRoute[];
}

/** `/api/plugins/<id>/<version>/<rest>`, on the raw path: ids and versions are never decoded. */
const pluginPath = /^\/api\/plugins\/([^/]*)\/([^/]*)(\/.*)?$/;
const versionSegment = /^v([1-9]\d{0,8})$/;
/** An absolute URL whose path is under `/api/v1/`, the admin API. */
const adminPath = /^[a-z][a-z\d+.-]*:\/\/[^/?#]*\/api\/v1(?:[/?#]|$)/i;
/** Methods a client may repeat without changing the outcome (RFC 9110, section 9.2.2). */
const idempotent: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS", "TRACE", "PUT", "DELETE"]);

/**
 * The admin API answers the manager's statuses as the contract describes them. The response is
 * not declared as a schema, so that Eden keeps the literal problem codes: this assignment is what
 * fails to compile if the manager and the contract drift apart.
 */
const toContract = (status: ManagerStatus): PluginStatus => status;

const callerOf = (request: Request) => RequestAbilities.use(abilities => abilities.forRequest(request));
const abilityOf = (request: Request) => Effect.map(callerOf(request), caller => caller.ability);

/** What a host route reads from the listener: the socket's peer. */
interface SocketInfo {
  readonly requestIP: (request: Request) => { readonly address: string } | null;
}

/** Paths a host route may not take: the admin API and the plugin gate answer there. */
const reservedPath = /^\/api\/(?:v1|plugins)(?:[/*]|$)/;

/** One Elysia instance serving the host's own routes, mounted after the hooks that every route gets. */
function hostRoutesOf(routes: readonly HostRoute[], idOf: (request: Request) => string) {
  const app = new Elysia({ name: "ntplatform/host-routes" });
  for (const route of routes) {
    if (reservedPath.test(route.path)) throw new Error(`The host route ${route.path} overlaps the platform API`);
    // Elysia registers the route on the instance itself; the type of the instance stays plain, so
    // that Eden's type of the host does not depend on which backend the host chose.
    // The handler reads the body: Elysia must not consume it.
    app.all(
      route.path,
      { parse: "none" },
      ({ request, server }: { readonly request: Request; readonly server: SocketInfo | null }) =>
        route.handle(request, { requestId: idOf(request), socketAddress: server?.requestIP(request)?.address })
    );
  }
  return app;
}

/**
 * Status of a plugin the caller may `action`. A caller whose rules depend on the plugin gets a
 * 403 for an unknown id too, so that it cannot tell which ids exist.
 */
const authorizedStatus = (request: Request, action: "read" | "enable" | "disable", id: string) =>
  Effect.gen(function* () {
    const ability = yield* abilityOf(request);
    yield* authorize(ability, action, "Plugin");
    const manager = yield* PluginManager;
    const status = yield* manager
      .status(id)
      .pipe(
        Effect.catchTag("UnknownPlugin", (error): Effect.Effect<never, UnknownPlugin | Forbidden> =>
          mayActOnAnyPlugin(ability, action) ? Effect.fail(error) : Effect.fail(new Forbidden())
        )
      );
    yield* authorize(ability, action, pluginSubject(status));
    return { ability, manager, status };
  });

export function createHttpApp(options: HttpAppOptions) {
  const { runtime, routes } = options;
  const log = options.log ?? defaultLog;
  const isReady = options.isReady ?? (async () => true);
  const now = options.now ?? (() => new Date());
  const retryAfter = String(options.retryAfterSeconds ?? 5);
  const loadFailures = options.loadFailures ?? Effect.succeed([]);
  const reloadPlugin = options.reloadPlugin;
  const requests = new WeakMap<Request, { requestId: string; startedAt: number }>();
  const run = makeRunner(runtime, {
    onDefect: (cause, context) =>
      log("error", "request.failed", { requestId: requestIdOf(context), errorType: errorType(Cause.squash(cause)) }),
  });

  /** A status with the API versions the plugin mounted. */
  const withVersions = (status: ManagerStatus): PluginStatus => {
    const versions = routes.versions(status.id).map(describeVersion);
    return versions.length ? { ...toContract(status), versions } : toContract(status);
  };

  /** Lowest version above `mount` that is not past its sunset: where clients should move to. */
  const successorOf = (id: string, mount: MountedVersion, path: string) => {
    const next = routes
      .versions(id)
      .find(candidate => candidate.version > mount.version && !isSunset(candidate.deprecated, now()));
    return next && `/api/plugins/${id}/v${next.version}${path}`;
  };

  /** What the plugin mounted for the version in the path, or why the request cannot reach it. */
  const gate = (incoming: Request, id: string, versionSegmentValue: string, path: string) =>
    Effect.gen(function* () {
      // An encoded or malformed id never reaches the manager: `dem%6F` is not an alias of `demo`.
      if (!isPluginId(id)) return yield* new UnknownPlugin({ id });
      const manager = yield* PluginManager;
      yield* failUnlessEnabled(yield* manager.status(id));
      const version = Number(versionSegment.exec(versionSegmentValue)?.[1] ?? Number.NaN);
      const mount = routes.find(id, version);
      if (!mount)
        return yield* new UnknownApiVersion({ available: routes.versions(id).map(mounted => mounted.version) });
      const sunset = mount.deprecated?.sunset;
      if (sunset && isSunset(mount.deprecated, now())) {
        return yield* new ApiVersionSunset({ sunset, successor: successorOf(id, mount, path) });
      }
      const { ability, principal } = yield* callerOf(incoming);
      return { mount, ability, principal, successor: successorOf(id, mount, path) };
    });

  return (
    new Elysia()
      .onRequest(({ request: incoming, set }) => {
        const requestId = crypto.randomUUID();
        requests.set(incoming, { requestId, startedAt: performance.now() });
        set.headers["x-request-id"] = requestId;
        // The admin API describes the host's current state, its problems included: never cache it.
        // Plugin routes decide for themselves; the gate marks its own answers.
        if (adminPath.test(incoming.url)) set.headers["cache-control"] = "no-store";
      })
      .use(
        problemErrors({
          onUnexpected: (error, requestId) =>
            log("error", "request.failed", { requestId, errorType: errorType(error) }),
        })
      )
      .onAfterResponse(({ request: incoming, responseValue, route, set }) => {
        const context = requests.get(incoming);
        log("info", "request.completed", {
          requestId: context?.requestId,
          method: incoming.method,
          route: route ?? "unmatched",
          status:
            responseValue instanceof Response
              ? responseValue.status
              : typeof set.status === "number"
                ? set.status
                : 200,
          durationMs: Math.round(performance.now() - (context?.startedAt ?? performance.now())),
        });
      })
      .use(
        cors({
          origin: [...(options.corsOrigins ?? [])],
          exposeHeaders: ["x-request-id", "deprecation", "sunset", "link", "retry-after"],
          // Browsers cache preflights for at most two hours (Chromium).
          maxAge: 7200,
          credentials: options.corsCredentials ?? false,
        })
      )
      .use(hostRoutesOf(options.hostRoutes ?? [], request => requests.get(request)?.requestId ?? crypto.randomUUID()))
      .get("/health", () => ({ status: "ok" as const }))
      .get("/ready", async context =>
        (await isReady()) ? { status: "ready" as const } : run(context, Effect.fail(new NotReady()), { NotReady: 503 })
      )
      .group("/api/v1/plugins", app =>
        app
          .get("/", {}, context =>
            run(
              context,
              Effect.gen(function* () {
                const ability = yield* abilityOf(context.request);
                yield* authorize(ability, "read", "Plugin");
                const statuses = yield* PluginManager.use(manager => manager.list);
                return statuses.filter(status => ability.can("read", pluginSubject(status))).map(withVersions);
              }),
              { Forbidden: 403 }
            )
          )
          .get("/:id", { params: PluginIdParamsStandard }, context =>
            run(
              context,
              authorizedStatus(context.request, "read", context.params.id).pipe(
                Effect.map(({ status }) => withVersions(status))
              ),
              { Forbidden: 403, UnknownPlugin: 404 }
            )
          )
          // The manager runs a lifecycle operation to its end even when the caller goes away, so a
          // dropped connection never leaves a plugin half-enabled.
          .post("/:id/enable", { params: PluginIdParamsStandard }, context =>
            run(
              context,
              authorizedStatus(context.request, "enable", context.params.id).pipe(
                Effect.flatMap(({ manager }) => manager.enable(context.params.id)),
                Effect.map(withVersions)
              ),
              { Forbidden: 403, UnknownPlugin: 404 }
            )
          )
          .post("/:id/disable", { params: PluginIdParamsStandard }, context =>
            run(
              context,
              authorizedStatus(context.request, "disable", context.params.id).pipe(
                Effect.flatMap(({ manager }) => manager.disable(context.params.id)),
                Effect.map(withVersions)
              ),
              { Forbidden: 403, UnknownPlugin: 404 }
            )
          )
          // Loads the plugin's code from its package again: what a person runs after changing a file
          // the loader does not watch (outside the package, in its `node_modules`). Allowed to whoever
          // may enable the plugin, since it restarts it. The upgrade runs to its end, as an enable does.
          .post("/:id/reload", { params: PluginIdParamsStandard }, context =>
            run(
              context,
              authorizedStatus(context.request, "enable", context.params.id).pipe(
                Effect.flatMap(
                  (): Effect.Effect<ManagerStatus, ReloadUnavailable | PluginNotReloadable | PluginReloadFailed> =>
                    reloadPlugin === undefined ? Effect.fail(new ReloadUnavailable()) : reloadPlugin(context.params.id)
                ),
                Effect.map(withVersions)
              ),
              {
                Forbidden: 403,
                UnknownPlugin: 404,
                ReloadUnavailable: 501,
                PluginNotReloadable: 409,
                PluginReloadFailed: {
                  status: 409,
                  detail: error => error.description,
                  extensions: error => ({ loadError: error.error }),
                },
              }
            )
          )
      )
      // Who the caller is and what they may do, for the dashboard to show what the API would allow.
      // The API stays the authority: every route checks the ability again.
      .get("/api/v1/me", {}, context =>
        run(
          context,
          Effect.map(callerOf(context.request), ({ ability, principal }) => ({
            principal: principal ?? null,
            rules: ability.rules,
          })),
          {}
        )
      )
      .get("/api/v1/plugin-load-failures", {}, context =>
        run(
          context,
          Effect.gen(function* () {
            // Not under `/api/v1/plugins`: `failures` is a valid plugin id, which `/:id` keeps serving.
            // A package that failed to load is not a plugin and may have no id: rules on plugin fields
            // have nothing to match, so only a caller who may read every plugin sees them.
            const ability = yield* abilityOf(context.request);
            if (!mayActOnAnyPlugin(ability, "read")) return yield* new Forbidden();
            return [...(yield* loadFailures)];
          }),
          { Forbidden: 403 }
        )
      )
      .all(
        "/api/plugins/:id/*",
        // The plugin's handler reads the body: the gate must not consume it.
        { parse: "none" },
        async context => {
          const { set } = context;
          const incoming = context.request;
          const url = new URL(incoming.url);
          const [, id = "", version = "", rest = "/"] = pluginPath.exec(url.pathname) ?? [];
          const requestId = requests.get(incoming)?.requestId ?? crypto.randomUUID();
          const gated = gate(incoming, id, version, rest).pipe(
            Effect.flatMap(({ mount, ability, principal, successor }) =>
              Effect.tryPromise({
                try: () =>
                  forward(mount, incoming, rest, {
                    requestId,
                    ability,
                    principal,
                    successor,
                    vary: set.headers["vary"],
                  }),
                catch: error => error,
              }).pipe(
                // Anything else a handler throws is a bug: a defect, answered with a generic 500.
                Effect.catch(error =>
                  error instanceof MountClosed ? Effect.fail(new PluginStopping()) : Effect.die(error)
                )
              )
            ),
            Effect.tapError(error =>
              Effect.sync(() => {
                // Gate answers describe the plugin's current state: never cache them.
                set.headers["cache-control"] = "no-store";
                if (error instanceof PluginStarting) set.headers["retry-after"] = retryAfter;
                // The handler may have applied the request: only an idempotent one is safe to retry.
                if (error instanceof PluginStopping && idempotent.has(incoming.method)) {
                  set.headers["retry-after"] = retryAfter;
                }
                if (error instanceof ApiVersionSunset) {
                  set.headers["sunset"] = error.sunset.toUTCString();
                  if (error.successor) set.headers["link"] = `<${error.successor}>; rel="successor-version"`;
                }
              })
            )
          );
          return run(context, gated, {
            UnknownPlugin: 404,
            PluginDisabled: 404,
            PluginWaiting: 503,
            PluginStarting: 503,
            PluginFailed: 503,
            PluginStopping: 503,
            UnknownApiVersion: { status: 404, extensions: error => ({ availableVersions: error.available }) },
            ApiVersionSunset: 410,
          });
        }
      )
  );
}

export type HttpApp = ReturnType<typeof createHttpApp>;

/** What the host depends on does not answer. */
class NotReady extends Data.TaggedError("NotReady")<{}> {}

/** Every state but `enabled` stops the request; the switch fails to compile on a new state. */
function failUnlessEnabled({
  state,
}: ManagerStatus): Effect.Effect<void, PluginDisabled | PluginWaiting | PluginStarting | PluginFailed> {
  switch (state) {
    case "enabled":
      return Effect.void;
    case "waiting":
      return Effect.fail(new PluginWaiting());
    // Migrations run before `enable`: to a client, both are the plugin starting.
    case "migrating":
    case "enabling":
      return Effect.fail(new PluginStarting());
    case "failed":
      return Effect.fail(new PluginFailed());
    case "registered":
    case "disabled":
      return Effect.fail(new PluginDisabled());
  }
}

/** Calls the plugin, then fixes the headers of its answer. */
async function forward(
  mount: MountedVersion,
  request: Request,
  path: string,
  context: {
    readonly requestId: string;
    readonly ability: PlatformAbility;
    readonly principal: Principal | undefined;
    readonly successor: string | undefined;
    /** The host's `Vary` (CORS adds `Origin`), which a plugin's `Vary` must not replace. */
    readonly vary: unknown;
  }
): Promise<Response> {
  const response = await mount.serve(request, path, context);
  const headers = new Headers(response.headers);
  // CORS is the host's decision: a plugin cannot widen it.
  const corsHeaders = Array.from(headers.keys()).filter(name => name.startsWith("access-control-"));
  for (const name of corsHeaders) headers.delete(name);
  headers.set("x-request-id", context.requestId);
  const vary = mergeVary(headers.get("vary"), typeof context.vary === "string" ? context.vary : null);
  if (vary) headers.set("vary", vary);
  if (mount.deprecated) setDeprecationHeaders(headers, mount.deprecated, context.successor);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** Union of two `Vary` values, case-insensitive, `*` winning. */
function mergeVary(...values: (string | null)[]): string | undefined {
  const names = new Map<string, string>();
  for (const value of values) {
    for (const name of value?.split(",") ?? []) {
      const trimmed = name.trim();
      if (trimmed) names.set(trimmed.toLowerCase(), trimmed);
    }
  }
  if (names.has("*")) return "*";
  return names.size ? [...names.values()].join(", ") : undefined;
}

function isSunset(deprecated: Deprecation | undefined, now: Date): boolean {
  return deprecated?.sunset !== undefined && deprecated.sunset.getTime() <= now.getTime();
}

function setDeprecationHeaders(
  headers: Headers,
  { since, sunset, link, sunsetLink }: Deprecation,
  successor: string | undefined
) {
  // RFC 9745: a Structured Field date, in seconds since the epoch.
  headers.set("deprecation", `@${Math.floor(since.getTime() / 1000)}`);
  // RFC 8594: an HTTP-date.
  if (sunset) headers.set("sunset", sunset.toUTCString());
  if (link) headers.append("link", `<${link}>; rel="deprecation"`);
  if (sunsetLink) headers.append("link", `<${sunsetLink}>; rel="sunset"`);
  if (successor) headers.append("link", `<${successor}>; rel="successor-version"`);
}

/** A mounted version as the admin API describes it. */
function describeVersion({ version, deprecated }: MountedVersion): ApiVersion {
  if (!deprecated) return { version };
  const { since, sunset, link, sunsetLink } = deprecated;
  return {
    version,
    deprecated: {
      since: since.toISOString(),
      ...(sunset ? { sunset: sunset.toISOString() } : {}),
      ...(link ? { link } : {}),
      ...(sunsetLink ? { sunsetLink } : {}),
    },
  };
}

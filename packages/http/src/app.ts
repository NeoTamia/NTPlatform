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
import { PluginIdParamsStandard, type ApiVersion, type PluginStatus } from "@neotamia/ntplatform-contracts";
import { PluginManager, UnknownPlugin, type PluginStatus as ManagerStatus } from "@neotamia/ntplatform-core";
import { isPluginId } from "@neotamia/ntplatform-sdk";
import { pluginSubject, type PlatformAbility } from "@neotamia/ntplatform-sdk/abilities";
import { makeRunner, problemErrors, requestIdOf, type Deprecation } from "@neotamia/ntplatform-sdk/http";
import { Cause, Data, Effect, type ManagedRuntime } from "effect";
import { Elysia } from "elysia";
import { Forbidden, RequestAbilities, authorize, mayActOnAnyPlugin } from "./abilities";
import { log as defaultLog, type Log } from "./logger";
import type { MountedVersion, PluginRoutes } from "./routes";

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
export class ApiVersionSunset extends Data.TaggedError("ApiVersionSunset")<{ readonly sunset: Date }> {}

export interface HttpAppOptions {
  /** Provides the plugin manager and the authorization port. */
  readonly runtime: ManagedRuntime.ManagedRuntime<PluginManager | RequestAbilities, never>;
  /** What plugins mounted, from the same `makePluginRoutes()` as the `Http` service. */
  readonly routes: PluginRoutes;
  readonly corsOrigins?: readonly (string | RegExp)[];
  /** Readiness of what the host depends on (database, ...). Defaults to always ready. */
  readonly isReady?: () => Promise<boolean>;
  /** `Retry-After` of a plugin that is starting, in seconds. Defaults to 5. */
  readonly retryAfterSeconds?: number;
  readonly log?: Log;
  /** Current time, for sunsets. Defaults to the clock. */
  readonly now?: () => Date;
}

/** `/api/plugins/<id>/<version>/<rest>`, on the raw path: ids and versions are never decoded. */
const pluginPath = /^\/api\/plugins\/([^/]*)\/([^/]*)(\/.*)?$/;
const versionSegment = /^v([1-9]\d{0,8})$/;

/**
 * The admin API answers the manager's statuses as the contract describes them. The response is
 * not declared as a schema, so that Eden keeps the literal problem codes: this assignment is what
 * fails to compile if the manager and the contract drift apart.
 */
const toContract = (status: ManagerStatus): PluginStatus => status;

const abilityOf = (request: Request) => RequestAbilities.use(abilities => abilities.forRequest(request));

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
  const requests = new WeakMap<Request, { requestId: string; startedAt: number }>();
  const run = makeRunner(runtime, {
    onDefect: (cause, context) =>
      log("error", "request.failed", { requestId: requestIdOf(context), errorType: errorTypeOf(Cause.squash(cause)) }),
  });

  /** A status with the API versions the plugin mounted. */
  const withVersions = (status: ManagerStatus): PluginStatus => {
    const versions = routes.versions(status.id).map(describeVersion);
    return versions.length ? { ...toContract(status), versions } : toContract(status);
  };

  /** What the plugin mounted for the version in the path, or why the request cannot reach it. */
  const gate = (incoming: Request, id: string, versionSegmentValue: string) =>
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
      if (sunset && sunset.getTime() <= now().getTime()) return yield* new ApiVersionSunset({ sunset });
      return { mount, ability: yield* abilityOf(incoming) };
    });

  return new Elysia()
    .onRequest(({ request: incoming, set }) => {
      const requestId = crypto.randomUUID();
      requests.set(incoming, { requestId, startedAt: performance.now() });
      set.headers["x-request-id"] = requestId;
    })
    .use(
      problemErrors({
        onUnexpected: (error, requestId) =>
          log("error", "request.failed", { requestId, errorType: errorTypeOf(error) }),
      })
    )
    .onAfterResponse(({ request: incoming, responseValue, route, set }) => {
      const context = requests.get(incoming);
      log("info", "request.completed", {
        requestId: context?.requestId,
        method: incoming.method,
        route: route ?? "unmatched",
        status:
          responseValue instanceof Response ? responseValue.status : typeof set.status === "number" ? set.status : 200,
        durationMs: Math.round(performance.now() - (context?.startedAt ?? performance.now())),
      });
    })
    .use(
      cors({
        origin: [...(options.corsOrigins ?? [])],
        exposeHeaders: ["x-request-id", "deprecation", "sunset", "link", "retry-after"],
        // Browsers cache preflights for at most two hours (Chromium); the API sends no cookies.
        maxAge: 7200,
      })
    )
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
        const gated = gate(incoming, id, version).pipe(
          Effect.tapError(error =>
            Effect.sync(() => {
              // Gate answers describe the plugin's current state: never cache them.
              set.headers["cache-control"] = "no-store";
              if (error instanceof PluginStarting) set.headers["retry-after"] = retryAfter;
              if (error instanceof ApiVersionSunset) set.headers["sunset"] = error.sunset.toUTCString();
            })
          ),
          Effect.flatMap(({ mount, ability }) =>
            Effect.promise(() => forward(routes, id, mount, incoming, rest, { requestId, ability }))
          )
        );
        return run(context, gated, {
          UnknownPlugin: 404,
          PluginDisabled: 404,
          PluginWaiting: 503,
          PluginStarting: 503,
          PluginFailed: 503,
          UnknownApiVersion: { status: 404, extensions: error => ({ availableVersions: error.available }) },
          ApiVersionSunset: 410,
        });
      }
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
  routes: PluginRoutes,
  id: string,
  mount: MountedVersion,
  request: Request,
  path: string,
  context: { readonly requestId: string; readonly ability: PlatformAbility }
): Promise<Response> {
  const response = await mount.serve(request, path, context);
  const headers = new Headers(response.headers);
  // CORS is the host's decision: a plugin cannot widen it.
  const corsHeaders = Array.from(headers.keys()).filter(name => name.startsWith("access-control-"));
  for (const name of corsHeaders) headers.delete(name);
  headers.set("x-request-id", context.requestId);
  if (mount.deprecated) {
    const successor = routes.versions(id).find(({ version }) => version > mount.version);
    setDeprecationHeaders(headers, mount.deprecated, successor && `/api/plugins/${id}/v${successor.version}${path}`);
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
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

function errorTypeOf(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

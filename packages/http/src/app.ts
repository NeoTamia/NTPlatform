/**
 * The host's Elysia app: health, the admin API and the plugin gate.
 *
 * Plugin routes are not Elysia routes: a single route, `/api/plugins/:id/*`, looks up what the
 * plugin mounted through {@link Http} and forwards the request to it. Routes therefore come and go
 * with the plugin's lifecycle, while the app itself never changes.
 *
 * @module
 */
import { cors } from "@elysia/cors";
import { PluginIdParamsStandard, pluginSubject, type PluginStatus } from "@neotamia/ntplatform-contracts";
import { PluginManager, type PluginStatus as ManagerStatus } from "@neotamia/ntplatform-core";
import { Cause, Data, Effect, type ManagedRuntime } from "effect";
import { Elysia } from "elysia";
import { RequestAbilities, authorize } from "./abilities";
import { makeRunner, problemOf, requestIdOf as routeRequestId } from "./effect-http";
import { problemErrors } from "./errors";
import { log as defaultLog, type Log } from "./logger";
import type { Deprecation, Mount, PluginRoutes } from "./routes";

/** The plugin is off: disabled, or registered and never enabled. */
export class PluginDisabled extends Data.TaggedError("PluginDisabled")<{}> {}
/** The plugin waits for services that no enabled plugin provides yet. */
export class PluginWaiting extends Data.TaggedError("PluginWaiting")<{ readonly waitingFor: readonly string[] }> {
  override get message(): string {
    return `Waiting for ${this.waitingFor.map(service => `"${service}"`).join(", ")}`;
  }
}
/** The plugin is enabling; the client should retry. */
export class PluginStarting extends Data.TaggedError("PluginStarting")<{}> {}
/** The plugin failed. Why stays in the admin API: it may name internal resources. */
export class PluginFailed extends Data.TaggedError("PluginFailed")<{}> {}
/** The plugin is enabled but did not mount this version. */
export class UnknownApiVersion extends Data.TaggedError("UnknownApiVersion")<{}> {}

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
}

/**
 * The admin API answers the manager's statuses as the contract describes them. The response is
 * not declared as a schema, so that Eden keeps the literal problem codes: this assignment is what
 * fails to compile if the manager and the contract drift apart.
 */
const toContract = (status: ManagerStatus): PluginStatus => status;

const abilityOf = (request: Request) => RequestAbilities.use(abilities => abilities.forRequest(request));

/** Status of a plugin the caller may `action`: 403 before 404, so ids do not leak. */
const authorizedStatus = (request: Request, action: "read" | "enable" | "disable", id: string) =>
  Effect.gen(function* () {
    const ability = yield* abilityOf(request);
    yield* authorize(ability, action, "Plugin");
    const manager = yield* PluginManager;
    const status = yield* manager.status(id);
    yield* authorize(ability, action, pluginSubject(toContract(status)));
    return { manager, status };
  });

const pluginPrefix = /^\/api\/plugins\/[^/]+\/v([1-9]\d*)(\/.*)?$/;

export function createHttpApp(options: HttpAppOptions) {
  const { runtime, routes } = options;
  const log = options.log ?? defaultLog;
  const isReady = options.isReady ?? (async () => true);
  const retryAfter = String(options.retryAfterSeconds ?? 5);
  const requests = new WeakMap<Request, { requestId: string; startedAt: number }>();
  const requestIdOf = (request: Request) => requests.get(request)?.requestId;
  const run = makeRunner(runtime, {
    onDefect: (cause, context) =>
      log("error", "request.failed", {
        requestId: routeRequestId(context),
        errorType: errorTypeOf(Cause.squash(cause)),
      }),
  });

  /** What the plugin mounted for the version in the path, or why the request cannot reach it. */
  const gate = (id: string, version: number) =>
    Effect.gen(function* () {
      const manager = yield* PluginManager;
      yield* failUnlessEnabled(yield* manager.status(id));
      const mount = routes.find(id, version);
      if (!mount) return yield* new UnknownApiVersion();
      return mount;
    });

  return new Elysia()
    .onRequest(({ request, set }) => {
      const requestId = crypto.randomUUID();
      requests.set(request, { requestId, startedAt: performance.now() });
      set.headers["x-request-id"] = requestId;
    })
    .use(
      problemErrors({
        onUnexpected: (error, requestId) =>
          log("error", "request.failed", { requestId, errorType: errorTypeOf(error) }),
      })
    )
    .onAfterResponse(({ request, responseValue, route, set }) => {
      const context = requests.get(request);
      log("info", "request.completed", {
        requestId: context?.requestId,
        method: request.method,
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
        // @elysia/cors 2 no longer allows credentials by default; keep the 1.x response headers.
        credentials: true,
      })
    )
    .get("/health", () => ({ status: "ok" as const }))
    .get("/ready", async ({ request }) =>
      (await isReady()) ? { status: "ready" as const } : problemOf(503, "NotReady", requestIdOf(request))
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
              return statuses.map(toContract).filter(status => ability.can("read", pluginSubject(status)));
            }),
            { Forbidden: 403 }
          )
        )
        .get("/:id", { params: PluginIdParamsStandard }, context =>
          run(
            context,
            authorizedStatus(context.request, "read", context.params.id).pipe(
              Effect.map(({ status }) => toContract(status))
            ),
            { Forbidden: 403, UnknownPlugin: 404 }
          )
        )
        .post("/:id/enable", { params: PluginIdParamsStandard }, context =>
          run(
            context,
            authorizedStatus(context.request, "enable", context.params.id).pipe(
              Effect.flatMap(({ manager }) => manager.enable(context.params.id)),
              Effect.map(toContract)
            ),
            { Forbidden: 403, UnknownPlugin: 404 }
          )
        )
        .post("/:id/disable", { params: PluginIdParamsStandard }, context =>
          run(
            context,
            authorizedStatus(context.request, "disable", context.params.id).pipe(
              Effect.flatMap(({ manager }) => manager.disable(context.params.id)),
              Effect.map(toContract)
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
        const { request, params, set } = context;
        const url = new URL(request.url);
        const match = pluginPrefix.exec(url.pathname);
        const gated = gate(params.id, Number(match?.[1] ?? Number.NaN)).pipe(
          Effect.tapError(error =>
            Effect.sync(() => {
              // Gate answers describe a transient state: never cache them.
              set.headers["cache-control"] = "no-store";
              if (error instanceof PluginStarting) set.headers["retry-after"] = retryAfter;
            })
          ),
          Effect.flatMap(mount =>
            Effect.promise(() => forward(mount, request, `${match?.[2] ?? "/"}${url.search}`, requestIdOf(request)))
          )
        );
        return run(context, gated, {
          UnknownPlugin: 404,
          PluginDisabled: 404,
          PluginWaiting: 503,
          PluginStarting: 503,
          PluginFailed: 503,
          UnknownApiVersion: 404,
        });
      }
    );
}

export type HttpApp = ReturnType<typeof createHttpApp>;

/** Every state but `enabled` stops the request; the switch fails to compile on a new state. */
function failUnlessEnabled({
  state,
  waitingFor = [],
}: ManagerStatus): Effect.Effect<void, PluginDisabled | PluginWaiting | PluginStarting | PluginFailed> {
  switch (state) {
    case "enabled":
      return Effect.void;
    case "waiting":
      return Effect.fail(new PluginWaiting({ waitingFor }));
    case "enabling":
      return Effect.fail(new PluginStarting());
    case "failed":
      return Effect.fail(new PluginFailed());
    case "registered":
    case "disabled":
      return Effect.fail(new PluginDisabled());
  }
}

/** Calls the plugin's handler with the plugin prefix stripped and the host's request id. */
async function forward(mount: Mount, request: Request, path: string, requestId: string | undefined) {
  const headers = new Headers(request.headers);
  // The id is the host's: a client cannot choose the one plugins log.
  if (requestId) headers.set("x-request-id", requestId);
  else headers.delete("x-request-id");
  const forwarded = new Request(new URL(path, request.url), {
    method: request.method,
    headers,
    body: request.body,
    redirect: request.redirect,
    signal: request.signal,
  });
  const response = await mount.handler(forwarded);
  const responseHeaders = new Headers(response.headers);
  if (requestId) responseHeaders.set("x-request-id", requestId);
  if (mount.deprecated) setDeprecationHeaders(responseHeaders, mount.deprecated);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: responseHeaders,
  });
}

function setDeprecationHeaders(headers: Headers, { since, sunset, link }: Deprecation) {
  // RFC 9745: a Structured Field date, in seconds since the epoch.
  headers.set("deprecation", `@${Math.floor(since.getTime() / 1000)}`);
  // RFC 8594: an HTTP-date.
  if (sunset) headers.set("sunset", sunset.toUTCString());
  if (link) headers.append("link", `<${link}>; rel="deprecation"`);
}

function errorTypeOf(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

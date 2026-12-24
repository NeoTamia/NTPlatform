/**
 * The host side of the `Http` service: where plugins' mounts live and how requests reach them.
 *
 * Each mount belongs to the scope of the `enable` that created it. Its release removes it (only
 * if it is still the current mount of its version), aborts its in-flight requests and waits for
 * them, bounded. A new `enable` of the same plugin may mount the version again while a slow
 * release of the previous one has not reached the mount yet: the new mount replaces the stale one.
 *
 * @module
 */
import { Plugin, type Logger } from "@neotamia/ntplatform-sdk";
import type { PlatformAbility } from "@neotamia/ntplatform-sdk/abilities";
import {
  VersionAlreadyMounted,
  type Deprecation,
  type Handler,
  type HttpShape,
  type MountOptions,
  type RequestContext,
} from "@neotamia/ntplatform-sdk/http";
import { Duration, Effect, Scope } from "effect";

/** A version as the gate sees it. */
export interface MountedVersion {
  readonly version: number;
  readonly deprecated?: Deprecation;
  /**
   * Calls the plugin's handler with `path` as the request path. The release of the mount waits for
   * the returned response, body included, and aborts it if it takes too long.
   */
  readonly serve: (
    request: Request,
    path: string,
    context: { readonly requestId: string; readonly ability: PlatformAbility }
  ) => Promise<Response>;
}

export interface PluginRoutes {
  /** The service to give plugins through `PluginManagerOptions.services`. */
  readonly http: HttpShape;
  readonly find: (pluginId: string, version: number) => MountedVersion | undefined;
  /** The versions a plugin mounted, lowest first. */
  readonly versions: (pluginId: string) => readonly MountedVersion[];
}

export interface PluginRoutesOptions {
  /** How long a release waits for in-flight requests after aborting them. Defaults to 5 seconds. */
  readonly drainTimeout?: Duration.Input;
}

interface Mount extends MountedVersion {
  /** Scope of the `enable` that mounted it. */
  readonly scope: Scope.Scope;
  readonly controller: AbortController;
  readonly inFlight: Set<Promise<void>>;
}

export const makePluginRoutes = (options: PluginRoutesOptions = {}): PluginRoutes => {
  const mounts = new Map<string, Map<number, Mount>>();
  const contexts = new WeakMap<Request, RequestContext>();
  const drainTimeout = Duration.fromInputUnsafe(options.drainTimeout ?? "5 seconds");

  const makeMount = (
    version: number,
    handler: Handler,
    { deprecated, forwardCredentials = false }: MountOptions,
    scope: Scope.Scope,
    log: Logger
  ): Mount => {
    const controller = new AbortController();
    const inFlight = new Set<Promise<void>>();
    const serve: MountedVersion["serve"] = async (request, path, { requestId, ability }) => {
      const signal = AbortSignal.any([request.signal, controller.signal]);
      const headers = new Headers(request.headers);
      // The id is the host's: a client cannot choose the one plugins log.
      headers.set("x-request-id", requestId);
      if (!forwardCredentials) {
        headers.delete("authorization");
        headers.delete("cookie");
      }
      // Only the path changes: assigning it can never change the host, unlike `new URL(path, base)`
      // with a path such as `//evil.example`.
      const target = new URL(request.url);
      target.pathname = path;
      const forwarded = new Request(target, {
        method: request.method,
        headers,
        body: request.body,
        redirect: request.redirect,
        signal,
      });
      contexts.set(forwarded, { requestId, ability, log: withRequestId(log, requestId) });

      let finish!: () => void;
      const finished = new Promise<void>(resolve => (finish = resolve));
      inFlight.add(finished);
      void finished.then(() => inFlight.delete(finished));
      try {
        return track(await handler(forwarded), controller.signal, finish);
      } catch (error) {
        finish();
        throw error;
      }
    };
    return {
      version,
      ...(deprecated ? { deprecated } : {}),
      serve,
      scope,
      controller,
      inFlight,
    };
  };

  const mount: HttpShape["mount"] = (version, handler, mountOptions = {}) =>
    Effect.gen(function* () {
      if (!Number.isSafeInteger(version) || version < 1) {
        return yield* Effect.die(new RangeError(`API version must be a positive integer, got ${version}`));
      }
      const { id, log } = yield* Plugin;
      const scope = yield* Scope.Scope;
      yield* Effect.acquireRelease(
        Effect.suspend(() => {
          const versions = mounts.get(id) ?? new Map<number, Mount>();
          const current = versions.get(version);
          // The same `enable` mounting twice is a bug; another scope is a previous `enable` whose
          // release has not reached its mount yet.
          if (current?.scope === scope) return Effect.fail(new VersionAlreadyMounted({ plugin: id, version }));
          const created = makeMount(version, handler, mountOptions, scope, log);
          versions.set(version, created);
          mounts.set(id, versions);
          return Effect.succeed(created);
        }),
        created =>
          Effect.gen(function* () {
            const versions = mounts.get(id);
            if (versions?.get(version) === created) versions.delete(version);
            if (versions?.size === 0) mounts.delete(id);
            created.controller.abort(new Error(`"${id}" v${version} was unmounted`));
            if (created.inFlight.size === 0) return;
            yield* Effect.promise(() => Promise.allSettled(created.inFlight)).pipe(
              Effect.timeoutOrElse({
                duration: drainTimeout,
                orElse: () =>
                  Effect.sync(() =>
                    log.warn("requests still running after unmount", { version, requests: created.inFlight.size })
                  ),
              })
            );
          })
      );
    });

  return {
    http: { mount, context: request => contexts.get(request) },
    find: (pluginId, version) => mounts.get(pluginId)?.get(version),
    versions: pluginId => [...(mounts.get(pluginId)?.values() ?? [])].toSorted((a, b) => a.version - b.version),
  };
};

/**
 * Follows a response until its body is fully sent or cancelled, then calls `finish`. When the
 * mount is aborted, the body is cancelled too, so that a stream the handler keeps open (SSE)
 * does not outlive the plugin.
 */
function track(response: Response, unmounted: AbortSignal, finish: () => void): Response {
  if (!response.body) {
    finish();
    return response;
  }
  const reader = response.body.getReader();
  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    unmounted.removeEventListener("abort", cancel);
    finish();
  };
  // Done at once: nobody may be reading the body any more.
  const cancel = () => {
    void reader.cancel(unmounted.reason).catch(() => {});
    done();
  };
  // A handler that answers after the unmount gets its body cancelled right away.
  if (unmounted.aborted) cancel();
  else unmounted.addEventListener("abort", cancel, { once: true });
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (chunk.done) {
          controller.close();
          done();
        } else controller.enqueue(chunk.value);
      } catch (error) {
        controller.error(error);
        done();
      }
    },
    async cancel(reason) {
      done();
      await reader.cancel(reason);
    },
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

function withRequestId(log: Logger, requestId: string): Logger {
  return {
    info: (message, data) => log.info(message, { ...data, requestId }),
    warn: (message, data) => log.warn(message, { ...data, requestId }),
    error: (message, data) => log.error(message, { ...data, requestId }),
  };
}

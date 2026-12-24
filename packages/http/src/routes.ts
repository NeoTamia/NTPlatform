/**
 * The host side of the `Http` service: where plugins' mounts live and how requests reach them.
 *
 * Each mount belongs to the scope of the `enable` that created it. Its release removes it (only
 * if it is still the current mount of its version), aborts its in-flight requests and waits for
 * them, within one deadline shared by every mount of that scope. A new `enable` (or a `replace`)
 * may mount while a slow release of the previous one has not reached its mounts yet: its first
 * mount evicts every mount of the plugin left by another scope.
 *
 * A request never reaches a handler whose mount is closing: it fails with {@link MountClosed},
 * and so does a request whose handler has not answered when the mount closes.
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
import { Data, Duration, Effect, Scope } from "effect";

/** The mount closed before its handler answered: the plugin is being disabled or replaced. */
export class MountClosed extends Data.TaggedError("MountClosed")<{}> {}

/** Headers removed from forwarded requests unless the mount sets `forwardCredentials`. */
export const defaultCredentialHeaders: readonly string[] = [
  "authorization",
  "cookie",
  "proxy-authorization",
  "x-api-key",
];

/** A version as the gate sees it. */
export interface MountedVersion {
  readonly version: number;
  readonly deprecated?: Deprecation;
  /**
   * Calls the plugin's handler with `path` as the request path. The release of the mount waits for
   * the returned response, body included, and aborts it if it takes too long.
   *
   * @throws MountClosed when the mount closed before the handler answered.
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
  /**
   * How long the releases of one `enable` wait, together, for in-flight requests after aborting
   * them. Defaults to 5 seconds.
   */
  readonly drainTimeout?: Duration.Input;
  /** Request headers kept from plugins unless a mount sets `forwardCredentials`. */
  readonly credentialHeaders?: readonly string[];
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
  const drainMillis = Duration.toMillis(Duration.fromInputUnsafe(options.drainTimeout ?? "5 seconds"));
  const credentialHeaders = options.credentialHeaders ?? defaultCredentialHeaders;
  /** When the releases of a scope stop waiting for requests. */
  const drainDeadlines = new WeakMap<Scope.Scope, number>();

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
      if (controller.signal.aborted) throw new MountClosed();
      const signal = AbortSignal.any([request.signal, controller.signal]);
      const headers = new Headers(request.headers);
      // The id is the host's: a client cannot choose the one plugins log.
      headers.set("x-request-id", requestId);
      if (!forwardCredentials) for (const name of credentialHeaders) headers.delete(name);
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
      // Followed until the handler settles and its body is sent or cancelled, whoever wins below:
      // the client going away or the mount closing cancels the body, so nothing is held.
      const handled = (async () => handler(forwarded))().then(
        response => track(response, signal, finish),
        (error: unknown) => {
          finish();
          throw error;
        }
      );
      const { promise: closed, reject } = Promise.withResolvers<never>();
      const onClose = () => reject(new MountClosed());
      controller.signal.addEventListener("abort", onClose, { once: true });
      // The losing side settles later: keep its rejection from going unhandled.
      handled.catch(() => {});
      closed.catch(() => {});
      try {
        const response = await Promise.race([handled, closed]);
        // A handler that answered while the mount closed: its body is already cancelled.
        if (controller.signal.aborted) throw new MountClosed();
        return response;
      } finally {
        controller.signal.removeEventListener("abort", onClose);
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
      if (mountOptions.deprecated) validateDeprecation(version, mountOptions.deprecated);
      const { id, log } = yield* Plugin;
      const scope = yield* Scope.Scope;
      yield* Effect.acquireRelease(
        Effect.suspend(() => {
          const versions = mounts.get(id) ?? new Map<number, Mount>();
          if (versions.get(version)?.scope === scope) {
            return Effect.fail(new VersionAlreadyMounted({ plugin: id, version }));
          }
          // Mounts of another scope are what a previous `enable` (or the version a `replace`
          // swapped out) left behind while its release runs: none of them may be served any more.
          for (const [mounted, existing] of versions) if (existing.scope !== scope) versions.delete(mounted);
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
            // One deadline for every mount of the scope: releases run one after the other.
            const deadline = drainDeadlines.get(scope) ?? Date.now() + drainMillis;
            drainDeadlines.set(scope, deadline);
            if (created.inFlight.size === 0) return;
            yield* Effect.promise(() => Promise.allSettled(created.inFlight)).pipe(
              Effect.timeoutOrElse({
                duration: Duration.millis(Math.max(0, deadline - Date.now())),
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

const isValidDate = (date: Date) => date instanceof Date && Number.isFinite(date.getTime());

/** Dies on dates that would make the headers and the admin API meaningless. */
function validateDeprecation(version: number, { since, sunset }: Deprecation): void {
  if (!isValidDate(since)) throw new RangeError(`v${version}: \`deprecated.since\` is not a valid date`);
  if (sunset !== undefined && !isValidDate(sunset))
    throw new RangeError(`v${version}: \`deprecated.sunset\` is not a valid date`);
  if (sunset !== undefined && sunset.getTime() < since.getTime()) {
    throw new RangeError(`v${version}: \`deprecated.sunset\` is before \`deprecated.since\``);
  }
}

/**
 * Follows a response until its body is fully sent or cancelled, then calls `finish`. When `signal`
 * aborts (the client went away, or the mount closed), the body is cancelled: the server may never
 * read it, and a stream the handler keeps open (SSE) must not outlive the plugin.
 */
function track(response: Response, signal: AbortSignal, finish: () => void): Response {
  if (!response.body) {
    finish();
    return response;
  }
  const reader = response.body.getReader();
  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    signal.removeEventListener("abort", cancel);
    finish();
  };
  // Done at once: nobody may be reading the body any more.
  const cancel = () => {
    void reader.cancel(signal.reason).catch(() => {});
    done();
  };
  // A handler that answers after the abort gets its body cancelled right away.
  if (signal.aborted) cancel();
  else signal.addEventListener("abort", cancel, { once: true });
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

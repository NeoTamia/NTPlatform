/**
 * HTTP mount point the host gives plugins.
 *
 * A plugin lists {@link Http} in `requires` and mounts one handler per major API version in its
 * `enable`. The host serves it under `/api/plugins/<id>/v<N>/...` and hands the handler the request
 * with that prefix stripped, so an Elysia instance declares its routes from `/`. The mount belongs
 * to the plugin's scope: disabling or unregistering the plugin removes it, with no restart.
 *
 * @module
 */
import { Plugin } from "@neotamia/ntplatform-sdk";
import { Context, Data, Effect, type Scope } from "effect";

/** Serves one request. An Elysia instance's `handle` is one. */
export type Handler = (request: Request) => Response | Promise<Response>;

/**
 * A version kept for older clients. Its responses carry `Deprecation` (RFC 9745) and, when given,
 * `Sunset` (RFC 8594) and a `Link` to the documentation.
 */
export interface Deprecation {
  /** When the version was deprecated. */
  readonly since: Date;
  /** When the version stops answering. */
  readonly sunset?: Date;
  /** Where clients learn how to migrate (`rel="deprecation"`). */
  readonly link?: string;
}

export interface MountOptions {
  readonly deprecated?: Deprecation;
}

export class VersionAlreadyMounted extends Data.TaggedError("VersionAlreadyMounted")<{
  readonly plugin: string;
  readonly version: number;
}> {
  override get message(): string {
    return `"${this.plugin}" already mounted v${this.version}`;
  }
}

export interface HttpShape {
  /**
   * Serves `handler` under `/api/plugins/<plugin id>/v<version>` until the calling plugin's scope
   * closes. `version` is the major API version, a positive integer independent of the package
   * version.
   */
  readonly mount: (
    version: number,
    handler: Handler,
    options?: MountOptions
  ) => Effect.Effect<void, VersionAlreadyMounted, Scope.Scope | Plugin>;
}

/** HTTP mount point of the host. No plugin can provide it. */
export class Http extends Context.Service<Http, HttpShape>()("ntplatform/Http") {}

/** A mounted version. */
export interface Mount {
  readonly handler: Handler;
  readonly deprecated?: Deprecation;
}

/** The host side of {@link Http}: where the gate finds what plugins mounted. */
export interface PluginRoutes {
  /** The service to give plugins through `PluginManagerOptions.services`. */
  readonly http: HttpShape;
  readonly find: (pluginId: string, version: number) => Mount | undefined;
}

export const makePluginRoutes = (): PluginRoutes => {
  const mounts = new Map<string, Map<number, Mount>>();

  const mount: HttpShape["mount"] = (version, handler, options = {}) =>
    Effect.gen(function* () {
      if (!Number.isSafeInteger(version) || version < 1) {
        return yield* Effect.die(new RangeError(`API version must be a positive integer, got ${version}`));
      }
      const { id } = yield* Plugin;
      yield* Effect.acquireRelease(
        Effect.gen(function* () {
          const versions = mounts.get(id) ?? new Map<number, Mount>();
          if (versions.has(version)) return yield* new VersionAlreadyMounted({ plugin: id, version });
          versions.set(version, { handler, ...(options.deprecated ? { deprecated: options.deprecated } : {}) });
          mounts.set(id, versions);
        }),
        () =>
          Effect.sync(() => {
            const versions = mounts.get(id);
            versions?.delete(version);
            if (versions?.size === 0) mounts.delete(id);
          })
      );
    });

  return {
    http: { mount },
    find: (pluginId, version) => mounts.get(pluginId)?.get(version),
  };
};

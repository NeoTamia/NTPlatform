/**
 * HTTP mount point the host gives plugins.
 *
 * A plugin lists {@link Http} in `requires` and mounts one handler per major API version in its
 * `enable`. The host serves it under `/api/plugins/<id>/v<N>/...` and hands the handler the request
 * with that prefix stripped, so an Elysia instance declares its routes from `/`. The mount belongs
 * to the plugin's scope: disabling or unregistering the plugin aborts its in-flight requests,
 * waits for them (bounded) and removes its routes, with no restart.
 *
 * @module
 */
import { Context, Data, type Effect, type Scope } from "effect";
import type { PlatformAbility } from "../abilities";
import type { Logger, Plugin } from "../index";

/** Serves one request. An Elysia instance's `handle` is one. */
export type Handler = (request: Request) => Response | Promise<Response>;

/**
 * A version kept for older clients. Its responses carry `Deprecation` (RFC 9745), `Sunset`
 * (RFC 8594) and `Link` headers, including `rel="successor-version"` towards the next version the
 * plugin mounted. After `sunset`, the version answers 410 `API_VERSION_SUNSET`.
 */
export interface Deprecation {
  /** When the version was deprecated. */
  readonly since: Date;
  /** When the version stops answering. */
  readonly sunset?: Date;
  /** Where clients learn how to migrate (`rel="deprecation"`). */
  readonly link?: string;
  /** Where clients learn about the sunset (`rel="sunset"`). */
  readonly sunsetLink?: string;
}

export interface MountOptions {
  readonly deprecated?: Deprecation;
  /**
   * Forward the client's credentials. Off by default: the host already authenticated the caller,
   * and {@link HttpShape.context} gives the plugin its ability. The host strips `Authorization`,
   * `Cookie`, `Proxy-Authorization` and `X-Api-Key`, plus any header it adds to that list.
   */
  readonly forwardCredentials?: boolean;
}

/**
 * Who sends a request, as the host's authentication backend identified them. The shape is stable
 * across backends (the host's own accounts today, an OpenID Connect provider tomorrow): a plugin
 * keys its data on `id` and shows `displayName`, whichever backend the host runs.
 */
export interface Principal {
  /**
   * Opaque and stable identifier of the person within the host's identity backend: never reused,
   * unchanged when they rename themselves or change their email. With an OpenID Connect provider,
   * the token's `sub`. Another backend gives the same person another id.
   */
  readonly id: string;
  /** Name to show, never empty. Not unique and not stable: never key anything on it. */
  readonly displayName: string;
  /** Email address, when the backend knows one. Not proof that the person controls it. */
  readonly email?: string;
}

/**
 * What the host knows about the request a plugin handles.
 *
 * With a cookie-based backend, a safe request (`GET`, `HEAD`, `OPTIONS`) passes no origin check,
 * and a top-level `GET` from another site still carries the session (`SameSite=Lax`): a `GET`
 * route must never change anything.
 */
export interface RequestContext {
  /** Also in the forwarded request's `x-request-id` header. */
  readonly requestId: string;
  /** What the caller may do, as the host's authorization port decided. */
  readonly ability: PlatformAbility;
  /**
   * Who the caller is, or `undefined` for an anonymous request, and for a caller the host trusts
   * without knowing who they are (the host's admin token). Authorize on `ability`, never on this.
   */
  readonly principal: Principal | undefined;
  /** The plugin's logger, adding `requestId` to every line. */
  readonly log: Logger;
}

/**
 * The deprecation given to `mount` has a date that is not one, or a sunset before it starts. The
 * mount dies with it: the plugin's code is wrong, and the plugin fails with this type.
 */
export class InvalidDeprecation extends Data.TaggedError("InvalidDeprecation")<{
  readonly version: number;
  readonly field: "since" | "sunset";
  /** `invalid`: not a date. `before-since`: the sunset comes before the deprecation. */
  readonly problem: "invalid" | "before-since";
}> {
  override get message(): string {
    return this.problem === "invalid"
      ? `v${this.version}: \`deprecated.${this.field}\` is not a valid date`
      : `v${this.version}: \`deprecated.sunset\` is before \`deprecated.since\``;
  }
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
  /** Context of a request the host forwarded, or `undefined` for any other request. */
  readonly context: (request: Request) => RequestContext | undefined;
}

/** HTTP mount point of the host. No plugin can provide it. */
export class Http extends Context.Service<Http, HttpShape>()("ntplatform/Http") {}

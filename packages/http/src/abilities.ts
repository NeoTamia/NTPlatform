/**
 * Authentication and authorization port of the HTTP layer: who sends a request (its principal, or
 * nobody) and what they may do (a CASL ability).
 *
 * The host injects one implementation: the admin token ({@link RequestAbilities.bearerToken}),
 * cookie sessions (`@neotamia/ntplatform-auth-better-auth`), or tomorrow the access tokens of an
 * OpenID Connect provider. Plugins never see the port: they read the result through
 * `Http.context(request)`, which stays the same whichever implementation the host chose. A denial
 * is the `Forbidden` failure, which the admin API answers with a 403 `FORBIDDEN`.
 *
 * @module
 */
import { createHash, timingSafeEqual } from "node:crypto";
import {
  createPlatformAbility,
  everything,
  type ActionOf,
  type PlatformAbility,
  type SubjectInstance,
} from "@neotamia/ntplatform-sdk/abilities";
import type { Principal } from "@neotamia/ntplatform-sdk/http";
import { Context, Data, Effect, Layer } from "effect";

export class Forbidden extends Data.TaggedError("Forbidden")<{}> {}

/** The caller of a request, as the port identified and authorized them. */
export interface RequestCaller {
  /** What the caller may do. Anonymous callers get an ability too, usually one that grants nothing. */
  readonly ability: PlatformAbility;
  /** Who the caller is; `undefined` when nobody is identified (anonymous, or the admin token). */
  readonly principal: Principal | undefined;
}

export interface RequestAbilitiesShape {
  /**
   * Identifies and authorizes the caller of this request, once per request. A credential that is
   * missing, invalid or expired is not a failure: the caller is anonymous. A backend that cannot
   * answer (its database is down) dies, which the host answers with a 500.
   */
  readonly forRequest: (request: Request) => Effect.Effect<RequestCaller>;
}

export class RequestAbilities extends Context.Service<RequestAbilities, RequestAbilitiesShape>()(
  "ntplatform/http/RequestAbilities"
) {
  /**
   * Grants everything to the bearer of `token` and nothing to anyone else. Without a token (or an
   * empty one), every request is denied. Meant for a playground or a single-operator host.
   */
  static bearerToken(token: string | undefined): Layer.Layer<RequestAbilities> {
    const bearer = bearerCaller(token);
    return Layer.succeed(RequestAbilities, { forRequest: request => Effect.sync(() => bearer(request)) });
  }

  /**
   * The admin token for the requests that carry an `Authorization` header (a machine client, an
   * operator's script), and `other` for every other request (a browser's session cookie). A request
   * with a wrong token is anonymous: it never falls back to `other`. Without a token, `other` alone.
   */
  static bearerTokenOr(token: string | undefined, other: Layer.Layer<RequestAbilities>): Layer.Layer<RequestAbilities> {
    if (!token) return other;
    const bearer = bearerCaller(token);
    return Layer.effect(
      RequestAbilities,
      Effect.map(RequestAbilities, fallback =>
        RequestAbilities.of({
          forRequest: request =>
            request.headers.has("authorization") ? Effect.sync(() => bearer(request)) : fallback.forRequest(request),
        })
      )
    ).pipe(Layer.provide(other));
  }

  /** A port that grants `ability` to every request, anonymously: for tests and examples. */
  static fixed(ability: PlatformAbility): Layer.Layer<RequestAbilities> {
    return Layer.succeed(RequestAbilities, {
      forRequest: () => Effect.succeed({ ability, principal: undefined }),
    });
  }
}

/** Fails with `Forbidden` unless the ability allows `action` on plugins, or on this plugin. */
export const authorize = (
  ability: PlatformAbility,
  action: ActionOf<"Plugin">,
  subject: "Plugin" | SubjectInstance<"Plugin">
): Effect.Effect<void, Forbidden> => (ability.can(action, subject) ? Effect.void : Effect.fail(new Forbidden()));

/**
 * Whether the caller may `action` every plugin: its rules for it have no conditions, and the
 * strongest allows it. Only such a caller learns that a plugin does not exist (404); anyone whose
 * rules depend on the plugin gets 403 for an unknown id and for a denied one alike.
 */
export const mayActOnAnyPlugin = (ability: PlatformAbility, action: ActionOf<"Plugin">): boolean => {
  const rules = ability.rulesFor(action, "Plugin");
  // `rulesFor` lists the rules by priority, the last one defined first.
  const strongest = rules[0];
  return strongest !== undefined && !strongest.inverted && rules.every(rule => rule.conditions === undefined);
};

/** Whoever presents `token` may do anything, as nobody in particular; anyone else nothing. */
function bearerCaller(token: string | undefined): (request: Request) => RequestCaller {
  const expected = token ? digest(token) : undefined;
  // The token names nobody: its bearer has every right and no identity.
  const admin: RequestCaller = { ability: createPlatformAbility(everything), principal: undefined };
  const nobody: RequestCaller = { ability: createPlatformAbility(), principal: undefined };
  return request => {
    const presented = /^Bearer (.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    // Comparing digests keeps the comparison constant-time whatever the presented length.
    return expected && presented && timingSafeEqual(digest(presented), expected) ? admin : nobody;
  };
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/**
 * Authorization port of the HTTP layer: what the caller of a request may do, as a CASL ability.
 *
 * The host injects the implementation (a session, an identity provider, ...). A denial is the
 * `Forbidden` failure, which the admin API answers with a 403 `FORBIDDEN`.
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
import { Context, Data, Effect, Layer } from "effect";

export class Forbidden extends Data.TaggedError("Forbidden")<{}> {}

export interface RequestAbilitiesShape {
  /** Builds the ability of the caller of this request. */
  readonly forRequest: (request: Request) => Effect.Effect<PlatformAbility>;
}

export class RequestAbilities extends Context.Service<RequestAbilities, RequestAbilitiesShape>()(
  "ntplatform/http/RequestAbilities"
) {
  /**
   * Grants everything to the bearer of `token` and nothing to anyone else. Without a token (or an
   * empty one), every request is denied. Meant for a playground or a single-operator host.
   */
  static bearerToken(token: string | undefined): Layer.Layer<RequestAbilities> {
    const expected = token ? digest(token) : undefined;
    const admin = createPlatformAbility(everything);
    const nobody = createPlatformAbility();
    return Layer.succeed(RequestAbilities, {
      forRequest: request =>
        Effect.sync(() => {
          const presented = /^Bearer (.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
          // Comparing digests keeps the comparison constant-time whatever the presented length.
          return expected && presented && timingSafeEqual(digest(presented), expected) ? admin : nobody;
        }),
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

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

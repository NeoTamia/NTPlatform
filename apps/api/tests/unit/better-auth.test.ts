import { describe, expect, test } from "bun:test";
import { RequestAbilities } from "@neotamia/ntplatform-http";
import { createPlatformAbility } from "@neotamia/ntplatform-sdk/abilities";
import { Effect } from "effect";
import { hostAuthOf } from "@/auth/better-auth";

/** A backend whose sessions grant reading plugins to everyone. */
const backend = {
  abilities: RequestAbilities.fixed(createPlatformAbility([{ action: "read", subject: "Plugin" }])),
  routes: [],
  syncPluginRoles: async () => ({ created: [], updated: [], refused: [], retired: [] }),
  subjectOwnerOf: (subject: string) => (subject === "Note" ? "notes" : undefined),
};

const rulesFor = (auth: ReturnType<typeof hostAuthOf>, headers: Record<string, string>) =>
  Effect.runPromise(
    RequestAbilities.use(port => port.forRequest(new Request("http://api.test/", { headers }))).pipe(
      Effect.provide(auth.abilities)
    )
  ).then(caller => caller.ability.rules);

describe("the Better Auth host", () => {
  test("keeps the admin token for machine clients, next to sessions", async () => {
    const auth = hostAuthOf(backend, () => {}, "machine-client-token");
    expect(await rulesFor(auth, { authorization: "Bearer machine-client-token" })).toEqual([
      { action: "manage", subject: "all" },
    ]);
    expect(await rulesFor(auth, { authorization: "Bearer wrong" })).toEqual([]);
    expect(await rulesFor(auth, {})).toEqual([{ action: "read", subject: "Plugin" }]);
  });

  test("logs the roles the sync created, rewrote, refused and retired, by id", async () => {
    const events: string[] = [];
    const auth = hostAuthOf(
      {
        ...backend,
        syncPluginRoles: async () => ({
          created: ["notes:reader"],
          updated: ["notes:editor"],
          refused: [{ id: "thief:steal", reason: "..." }],
          retired: ["gone:role"],
        }),
      },
      (_level, event, fields) => void events.push(`${event} ${fields?.role}`),
      undefined
    );
    await auth.syncPluginRoles?.(new Map(), new Set());
    expect(events).toEqual([
      "auth.role.created notes:reader",
      "auth.role.updated notes:editor",
      "auth.role.refused thief:steal",
      "auth.role.retired gone:role",
    ]);
  });

  test("without an admin token, only sessions count", async () => {
    const auth = hostAuthOf(backend, () => {}, undefined);
    expect(await rulesFor(auth, { authorization: "Bearer anything" })).toEqual([{ action: "read", subject: "Plugin" }]);
  });
});

import { describe, expect, test } from "bun:test";
import { PluginManager } from "@neotamia/ntplatform-core";
import { RequestAbilities, createHttpApp, makePluginRoutes } from "@neotamia/ntplatform-http";
import { createPlatformAbility } from "@neotamia/ntplatform-sdk/abilities";
import { Http } from "@neotamia/ntplatform-sdk/http";
import { Context, Effect, Layer, ManagedRuntime } from "effect";
import { NoteStoreInMemory } from "@/adapters/memory";
import { NoteStore } from "@/domain/notes";
import { makeExamplePlugin } from "@/plugin";

/** The in-memory store, counting the cleanups the periodic task runs. */
function countingStore() {
  const counter = { cleanUps: 0 };
  const store = Layer.effect(
    NoteStore,
    Effect.gen(function* () {
      const memory = yield* NoteStore;
      return NoteStore.of({
        ...memory,
        deleteExpired: now =>
          Effect.andThen(
            Effect.sync(() => counter.cleanUps++),
            memory.deleteExpired(now)
          ),
      });
    })
  ).pipe(Layer.provide(NoteStoreInMemory));
  return { counter, store };
}

const token = "example-plugin-test-token";
const admin = { authorization: `Bearer ${token}` };

/**
 * The admin token grants everything; `x-reader: <text>` grants reading the notes with that text
 * only, to check that the plugin authorizes each note rather than the subject type.
 */
const abilities = Layer.effect(
  RequestAbilities,
  Effect.map(RequestAbilities, bearer =>
    RequestAbilities.of({
      forRequest: request => {
        const text = request.headers.get("x-reader");
        if (text === null) return bearer.forRequest(request);
        return Effect.succeed({
          ability: createPlatformAbility([{ action: "read", subject: "Note", conditions: { text } }]),
          principal: undefined,
        });
      },
    })
  )
).pipe(Layer.provide(RequestAbilities.bearerToken(token)));

async function hostWithExample(options: { readonly maxNotes?: number } = {}) {
  const { counter, store } = countingStore();
  const routes = makePluginRoutes();
  const runtime = ManagedRuntime.make(
    Layer.merge(
      PluginManager.layer({
        services: Context.make(Http, routes.http),
        logger: () => ({ info: () => {}, warn: () => {}, error: () => {} }),
      }),
      abilities
    )
  );
  const manager = <A, E>(f: (manager: PluginManager["Service"]) => Effect.Effect<A, E>) =>
    runtime.runPromise(PluginManager.use(f));
  await manager(m => m.register(makeExamplePlugin({ cleanUpEvery: "5 millis", store, ...options })));
  const app = createHttpApp({ runtime, routes, log: () => {} });
  // As the admin, unless the request brings its own headers.
  const request = (path: string, init: RequestInit = {}) =>
    app.handle(new Request(`http://localhost/api/plugins/example/v1${path}`, { headers: admin, ...init }));
  return { counter, manager, request, runtime };
}

const post = (body: unknown, headers: Record<string, string> = admin): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});

describe("example plugin", () => {
  test("serves its v1 API while enabled", async () => {
    const { manager, request, runtime } = await hostWithExample();
    expect((await request("/notes")).status).toBe(404);
    expect((await manager(m => m.enable("example"))).state).toBe("enabled");

    const created = await request("/notes", post({ text: "hello", ttlSeconds: 60 }));
    expect(created.status).toBe(201);
    const note = (await created.json()) as { id: string; text: string };
    expect(note.text).toBe("hello");
    expect(await (await request("/notes")).json()).toEqual([note]);
    expect(await (await request(`/notes/${note.id}`)).json()).toEqual(note);

    const missing = await request("/notes/nope");
    expect(missing.status).toBe(404);
    const notFound = await missing.json();
    expect(notFound).toMatchObject({ code: "NOTE_NOT_FOUND" });
    // The error's message is for logs: no `detail` unless the adapter gives one.
    expect(notFound).not.toHaveProperty("detail");
    const blank = await request("/notes", post({ text: " ", ttlSeconds: 60 }));
    expect(blank.status).toBe(422);
    expect(await blank.json()).toMatchObject({ code: "VALIDATION_ERROR", on: "body", property: "/text" });
    expect((await request("/notes", post({ text: "x", ttlSeconds: 0 }))).status).toBe(422);
    await runtime.dispose();
  });

  test("only an allowed caller may read or post notes", async () => {
    const { manager, request, runtime } = await hostWithExample();
    await manager(m => m.enable("example"));
    const anonymous = await request("/notes", post({ text: "hello", ttlSeconds: 60 }, {}));
    expect(anonymous.status).toBe(403);
    expect(await anonymous.json()).toMatchObject({ code: "FORBIDDEN" });
    expect(await (await request("/notes")).json()).toEqual([]);
    // Reading needs the `read` action on notes, too.
    const reads = await Promise.all([request("/notes", { headers: {} }), request("/notes/any", { headers: {} })]);
    expect(reads.map(response => response.status)).toEqual([403, 403]);
    await runtime.dispose();
  });

  test("authorizes each note, not only the subject type", async () => {
    const { manager, request, runtime } = await hostWithExample();
    await manager(m => m.enable("example"));
    const [shown, hidden] = await Promise.all(
      ["public", "private"].map(async text => (await request("/notes", post({ text, ttlSeconds: 60 }))).json())
    );
    const reader = { headers: { "x-reader": "public" } };
    expect(await (await request("/notes", reader)).json()).toEqual([shown]);
    expect(await (await request(`/notes/${(shown as { id: string }).id}`, reader)).json()).toEqual(shown);
    // A note the reader may not see answers like a missing one.
    const denied = await request(`/notes/${(hidden as { id: string }).id}`, reader);
    expect(denied.status).toBe(404);
    expect(await denied.json()).toMatchObject({ code: "NOTE_NOT_FOUND" });
    await runtime.dispose();
  });

  test("caps the number of notes", async () => {
    const { manager, request, runtime } = await hostWithExample({ maxNotes: 1 });
    await manager(m => m.enable("example"));
    expect((await request("/notes", post({ text: "one", ttlSeconds: 60 }))).status).toBe(201);
    const full = await request("/notes", post({ text: "two", ttlSeconds: 60 }));
    expect(full.status).toBe(409);
    expect(await full.json()).toMatchObject({
      code: "NOTE_LIMIT_REACHED",
      detail: "A note store holds at most 1 notes",
    });
    await runtime.dispose();
  });

  test("runs its cleanup periodically, and stops it when disabled", async () => {
    const { counter, manager, runtime } = await hostWithExample();
    await manager(m => m.enable("example"));
    await Bun.sleep(30);
    expect(counter.cleanUps).toBeGreaterThan(1);
    await manager(m => m.disable("example"));
    const stoppedAt = counter.cleanUps;
    await Bun.sleep(30);
    expect(counter.cleanUps).toBe(stoppedAt);
    await runtime.dispose();
  });
});

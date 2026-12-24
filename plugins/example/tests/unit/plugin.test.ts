import { describe, expect, test } from "bun:test";
import { PluginManager } from "@neotamia/ntplatform-core";
import { RequestAbilities, createHttpApp, makePluginRoutes } from "@neotamia/ntplatform-http";
import { Http } from "@neotamia/ntplatform-http/plugin";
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

async function hostWithExample() {
  const { counter, store } = countingStore();
  const routes = makePluginRoutes();
  const runtime = ManagedRuntime.make(
    Layer.merge(
      PluginManager.layer({
        services: Context.make(Http, routes.http),
        logger: () => ({ info: () => {}, warn: () => {}, error: () => {} }),
      }),
      RequestAbilities.bearerToken(undefined)
    )
  );
  const manager = <A, E>(f: (manager: PluginManager["Service"]) => Effect.Effect<A, E>) =>
    runtime.runPromise(PluginManager.use(f));
  await manager(m => m.register(makeExamplePlugin({ cleanUpEvery: "5 millis", store })));
  const app = createHttpApp({ runtime, routes, log: () => {} });
  const request = (path: string, init?: RequestInit) =>
    app.handle(new Request(`http://localhost/api/plugins/example/v1${path}`, init));
  return { counter, manager, request, runtime };
}

const post = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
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
    expect(await missing.json()).toMatchObject({ code: "NOTE_NOT_FOUND", detail: 'No note "nope"' });
    const blank = await request("/notes", post({ text: " ", ttlSeconds: 60 }));
    expect(blank.status).toBe(422);
    expect(await blank.json()).toMatchObject({ code: "VALIDATION_ERROR", on: "body", property: "/text" });
    expect((await request("/notes", post({ text: "x", ttlSeconds: 0 }))).status).toBe(422);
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

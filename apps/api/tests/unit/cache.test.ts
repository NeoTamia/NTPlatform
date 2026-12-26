import { afterEach, describe, expect, test } from "bun:test";
import { memoryCacheStore } from "@neotamia/ntplatform-cache-memory";
import { PluginManager } from "@neotamia/ntplatform-core";
import { definePlugin, type Logger, type PluginDefinition } from "@neotamia/ntplatform-sdk";
import { Cache, CacheStore } from "@neotamia/ntplatform-sdk/cache";
import { Effect, Layer, Option, Schema } from "effect";
import { CacheBackendNotInstalled, REDIS_CACHE_PACKAGE, loadCacheStore } from "@/cache";
import { createHost, type Host, type HostOptions } from "@/host";

let host: Host | undefined;
const silent: Logger = { info() {}, warn() {}, error() {} };

afterEach(async () => {
  await host?.runtime.dispose();
  host = undefined;
});

const start = async (options: Partial<HostOptions>) => {
  host = await createHost({
    corsOrigins: [],
    adminToken: undefined,
    log: () => {},
    discovery: { allow: {}, logger: silent },
    ...options,
  });
  return host;
};

const status = (id: string) => host!.runtime.runPromise(PluginManager.use(manager => manager.status(id)));

/** What each plugin read from the cache, by plugin id. */
const seen = new Map<string, Option.Option<string>>();

const writer = definePlugin({
  id: "writer",
  name: "Writer",
  requires: [Cache],
  enable: Effect.gen(function* () {
    const cache = yield* Cache;
    yield* cache.set("secret", Schema.String, "of the writer", { tags: ["shared"] });
    seen.set("writer", yield* cache.get("secret", Schema.String));
  }),
});

const reader = definePlugin({
  id: "reader",
  name: "Reader",
  requires: [Cache],
  enable: Effect.gen(function* () {
    const cache = yield* Cache;
    seen.set("reader", yield* cache.get("secret", Schema.String));
    // Nothing a plugin does reaches the entries of another one.
    yield* cache.invalidatePrefix("");
    yield* cache.invalidateTag("shared");
  }),
});

/** A memory backend whose release, and the plugin's, are recorded in `events`. */
const tracked = (events: string[]) => ({
  cache: Layer.effect(
    CacheStore,
    Effect.acquireRelease(
      Effect.gen(function* () {
        return yield* CacheStore;
      }),
      () => Effect.sync(() => events.push("backend released"))
    )
  ).pipe(Layer.provide(memoryCacheStore())),
  plugin: definePlugin({
    id: "tracked",
    name: "Tracked",
    requires: [Cache],
    enable: Effect.addFinalizer(() => Effect.sync(() => events.push("plugin stopped"))),
  }) satisfies PluginDefinition,
});

describe("host cache", () => {
  test("gives each plugin its own namespace of the chosen backend", async () => {
    seen.clear();
    await start({ cache: memoryCacheStore(), plugins: [writer, reader] });
    expect((await status("writer")).state).toBe("enabled");
    expect((await status("reader")).state).toBe("enabled");
    expect(seen.get("writer")).toEqual(Option.some("of the writer"));
    expect(seen.get("reader")).toEqual(Option.none());
    const store = await host!.runtime.runPromise(Effect.serviceOption(CacheStore).pipe(Effect.map(Option.isSome)));
    // The store stays the host's: plugins only see it through `Cache`.
    expect(store).toBe(false);
  });

  test("without a backend, a plugin that requires the cache waits", async () => {
    await start({ plugins: [writer] });
    const writerStatus = await status("writer");
    expect(writerStatus.state).toBe("waiting");
    expect(writerStatus.waitingFor).toEqual(["ntplatform/Cache"]);
  });

  test("stop releases the backend after the plugins stopped", async () => {
    const events: string[] = [];
    const { cache, plugin } = tracked(events);
    const started = await start({ cache, plugins: [plugin] });
    await started.stop();
    host = undefined;
    expect(events).toEqual(["plugin stopped", "backend released"]);
  });

  test("disposing the runtime alone releases the backend after the plugins stopped", async () => {
    const events: string[] = [];
    const { cache, plugin } = tracked(events);
    const started = await start({ cache, plugins: [plugin] });
    // Without `stop`, nothing disables the plugins first: the layers' order alone decides.
    await started.runtime.dispose();
    host = undefined;
    expect(events).toEqual(["plugin stopped", "backend released"]);
  });

  test("fails the startup when the backend cannot start", async () => {
    const broken = Layer.effect(CacheStore, Effect.fail(new Error("unreachable")));
    await expect(start({ cache: broken })).rejects.toThrow("unreachable");
  });

  test("refuses a Redis key prefix the backend does not accept, before connecting", async () => {
    await Promise.all(
      ["a:b", "", "x".repeat(65)].map(keyPrefix =>
        expect(loadCacheStore({ backend: "redis", url: "redis://127.0.0.1:1", keyPrefix })).rejects.toThrow(
          "CACHE_KEY_PREFIX must be"
        )
      )
    );
    expect(await loadCacheStore({ backend: "redis", url: "redis://127.0.0.1:1", keyPrefix: "staging" })).toBeDefined();
  });

  test("says which backend is not installed, and passes any other import failure on", async () => {
    const env = { backend: "redis", url: "redis://127.0.0.1:1", keyPrefix: "ntplatform" } as const;
    // Bun's failed import of a package that is not installed: its code, and the specifier itself.
    // (The Docker image check sees the real one.)
    const resolveError = { name: "ResolveMessage", code: "ERR_MODULE_NOT_FOUND", specifier: REDIS_CACHE_PACKAGE };
    const notInstalled = await loadCacheStore(env, { importRedis: () => Promise.reject(resolveError) }).catch(
      (error: unknown) => error
    );
    expect(notInstalled).toBeInstanceOf(CacheBackendNotInstalled);
    expect(notInstalled).toMatchObject({ backend: "redis", packageName: REDIS_CACHE_PACKAGE });
    // A real failed import of another package (what the backend itself imports): a broken
    // install, not a missing backend.
    await expect(
      loadCacheStore(env, { importRedis: () => import(`${REDIS_CACHE_PACKAGE}-dependency`) })
    ).rejects.toMatchObject({
      code: "ERR_MODULE_NOT_FOUND",
    });
    await expect(
      loadCacheStore(env, { importRedis: () => Promise.reject(new TypeError("broken")) })
    ).rejects.toBeInstanceOf(TypeError);
  });

  test("turns the Redis backend's eviction report into a fixed warning event", async () => {
    const options: unknown[] = [];
    const fake = {
      KEY_PREFIX_PATTERN: /^[a-z]+$/u,
      redisCacheStore: (given: { onUnsafeEviction?: (policy: string) => void }) => {
        options.push(given);
        return Layer.empty;
      },
    };
    const events: string[] = [];
    await loadCacheStore(
      { backend: "redis", url: "redis://127.0.0.1:1", keyPrefix: "staging" },
      // Only what loadCacheStore reads of the backend.
      { importRedis: async () => fake as never, warn: event => events.push(event) }
    );
    (options[0] as { onUnsafeEviction: (policy: string) => void }).onUnsafeEviction("allkeys-lru");
    expect(events).toEqual(["cache.redis.eviction_unsafe"]);
  });

  test("loads the memory backend from the environment's choice", async () => {
    await start({
      cache: await loadCacheStore({ backend: "memory", maxEntries: 10, maxBytes: 1024 }),
      plugins: [writer],
    });
    expect((await status("writer")).state).toBe("enabled");
  });
});

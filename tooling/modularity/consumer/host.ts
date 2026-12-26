// A minimal host of a project that installed the core, the SDK and the memory cache from npm: it
// registers a plugin that requires the cache and checks that the plugin reads what it wrote.
import { memoryCacheStore } from "@neotamia/ntplatform-cache-memory";
import { PluginManager } from "@neotamia/ntplatform-core";
import { definePlugin } from "@neotamia/ntplatform-sdk";
import { Cache, CacheStore, makeCache } from "@neotamia/ntplatform-sdk/cache";
import { Context, Effect, Layer, Option, Schema } from "effect";

const probe = definePlugin({
  id: "probe",
  name: "Probe",
  requires: [Cache],
  enable: Effect.gen(function* () {
    const cache = yield* Cache;
    yield* cache.set("greeting", Schema.String, "hello", { ttl: "1 minute", tags: ["probe"] });
    const read = yield* cache.get("greeting", Schema.String);
    if (Option.getOrUndefined(read) !== "hello") return yield* Effect.die(new Error("cache miss"));
  }),
});

const manager = Layer.unwrap(
  Effect.gen(function* () {
    const store = yield* CacheStore;
    return PluginManager.layer({ services: Context.make(Cache, makeCache(store)) });
  })
).pipe(Layer.provide(memoryCacheStore()));

const state = await Effect.runPromise(
  Effect.gen(function* () {
    const plugins = yield* PluginManager;
    yield* plugins.register(probe);
    yield* plugins.enableAll;
    return (yield* plugins.status("probe")).state;
  }).pipe(Effect.provide(manager))
);
if (state !== "enabled") throw new Error(`probe is ${state}`);
console.info("modularity consumer: probe enabled on the memory cache");

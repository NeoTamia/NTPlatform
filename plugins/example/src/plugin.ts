import { Http } from "@neotamia/ntplatform-http/plugin";
import { Plugin, definePlugin, type PluginDefinition } from "@neotamia/ntplatform-sdk";
import { Duration, Effect, Layer, Schedule } from "effect";
import { notesApiV1 } from "./adapters/http";
import { NoteStoreInMemory } from "./adapters/memory";
import { NoteStore, Notes } from "./domain/notes";

export interface ExamplePluginOptions {
  /** How often expired notes are deleted. Defaults to one minute. */
  readonly cleanUpEvery?: Duration.Input;
  /** Where notes are kept. Defaults to memory. */
  readonly store?: Layer.Layer<NoteStore>;
}

export const makeExamplePlugin = (options: ExamplePluginOptions = {}): PluginDefinition =>
  definePlugin({
    id: "example",
    name: "Example",
    requires: [Http],
    enable: Effect.gen(function* () {
      const { log } = yield* Plugin;
      const http = yield* Http;
      // Built in the plugin's scope: disabling the plugin releases the store and the services.
      const services = yield* Layer.build(Notes.layer.pipe(Layer.provide(options.store ?? NoteStoreInMemory)));

      const api = notesApiV1(services, {
        onUnexpected: error =>
          log.error("request failed", { errorType: error instanceof Error ? error.name : "UnknownError" }),
      });
      yield* http.mount(1, request => api.handle(request));

      // Forked in the plugin's scope: the task stops when the plugin is disabled.
      yield* Notes.use(notes => notes.cleanUp).pipe(
        Effect.tap(deleted => Effect.sync(() => deleted > 0 && log.info("expired notes deleted", { deleted }))),
        Effect.repeat(Schedule.spaced(options.cleanUpEvery ?? Duration.minutes(1))),
        Effect.provideContext(services),
        Effect.forkScoped
      );
    }),
  });

export default makeExamplePlugin();

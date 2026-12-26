import { Http } from "@neotamia/ntplatform-sdk/http";
import { Plugin, definePlugin, type PluginDefinition } from "@neotamia/ntplatform-sdk";
import { Duration, Effect, Layer, Schedule } from "effect";
import { notesApiV1 } from "./adapters/http";
import { NoteStoreInMemory } from "./adapters/memory";
import { NoteStore, Notes } from "./domain/notes";
import { exampleRoles } from "./abilities";

export interface ExamplePluginOptions {
  /** How often expired notes are deleted. Defaults to one minute. */
  readonly cleanUpEvery?: Duration.Input;
  /** Where notes are kept. Defaults to memory. */
  readonly store?: Layer.Layer<NoteStore>;
  /** Most notes kept at once. Defaults to 1000. */
  readonly maxNotes?: number;
}

export const makeExamplePlugin = (options: ExamplePluginOptions = {}): PluginDefinition =>
  definePlugin({
    id: "example",
    name: "Example",
    // `Note` is this plugin's subject (see ./abilities): no other plugin may grant it.
    subjects: ["Note"],
    roles: exampleRoles,
    requires: [Http],
    enable: Effect.gen(function* () {
      const { log } = yield* Plugin;
      const http = yield* Http;
      // Built in the plugin's scope: disabling the plugin releases the store and the services.
      const domain = Notes.layer(options.maxNotes === undefined ? {} : { maxNotes: options.maxNotes });
      const services = yield* Layer.build(domain.pipe(Layer.provide(options.store ?? NoteStoreInMemory)));

      const api = notesApiV1(services, { context: http.context, log });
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

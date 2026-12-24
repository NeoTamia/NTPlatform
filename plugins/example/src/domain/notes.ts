/**
 * Domain of the example plugin: short-lived notes.
 *
 * `NoteStore` is the driven port; `Notes` holds the use cases and only knows the port and the
 * clock, so adapters (memory, Drizzle, HTTP) plug in from the outside.
 *
 * @module
 */
import { Clock, Context, Effect, Layer, Option, Schema } from "effect";

export interface Note {
  readonly id: string;
  readonly text: string;
  /** ISO 8601. */
  readonly createdAt: string;
  /** ISO 8601. The note is deleted by the next cleanup after this instant. */
  readonly expiresAt: string;
}

export class NoteNotFound extends Schema.TaggedError<NoteNotFound>()("NoteNotFound", { id: Schema.String }) {
  override get message(): string {
    return `No note "${this.id}"`;
  }
}

/** Driven port: where notes are kept. */
export class NoteStore extends Context.Service<
  NoteStore,
  {
    readonly save: (note: Note) => Effect.Effect<void>;
    readonly find: (id: string) => Effect.Effect<Option.Option<Note>>;
    readonly list: Effect.Effect<readonly Note[]>;
    /** Deletes the notes that expired at `now` and returns how many. */
    readonly deleteExpired: (now: Date) => Effect.Effect<number>;
  }
>()("ntplatform-plugin-example/NoteStore") {}

/** Use cases. */
export class Notes extends Context.Service<
  Notes,
  {
    readonly create: (input: { readonly text: string; readonly ttlSeconds: number }) => Effect.Effect<Note>;
    readonly get: (id: string) => Effect.Effect<Note, NoteNotFound>;
    readonly list: Effect.Effect<readonly Note[]>;
    /** Deletes the expired notes; the plugin runs it periodically. */
    readonly cleanUp: Effect.Effect<number>;
  }
>()("ntplatform-plugin-example/Notes") {
  static readonly layer = Layer.effect(
    Notes,
    Effect.gen(function* () {
      const store = yield* NoteStore;
      const now = Effect.map(Clock.currentTimeMillis, millis => new Date(millis));
      return Notes.of({
        create: ({ text, ttlSeconds }) =>
          Effect.gen(function* () {
            const createdAt = yield* now;
            const note: Note = {
              id: crypto.randomUUID(),
              text: text.trim(),
              createdAt: createdAt.toISOString(),
              expiresAt: new Date(createdAt.getTime() + ttlSeconds * 1000).toISOString(),
            };
            yield* store.save(note);
            return note;
          }),
        get: id =>
          store
            .find(id)
            .pipe(
              Effect.flatMap(
                Option.match({ onNone: () => Effect.fail(new NoteNotFound({ id })), onSome: Effect.succeed })
              )
            ),
        list: store.list,
        cleanUp: Effect.flatMap(now, store.deleteExpired),
      });
    })
  );
}

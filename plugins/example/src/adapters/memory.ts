import { Effect, Layer, Option } from "effect";
import { NoteStore, type Note } from "../domain/notes";

/** `NoteStore` in memory: the notes live as long as the plugin is enabled. */
export const NoteStoreInMemory = Layer.sync(NoteStore, () => {
  const notes = new Map<string, Note>();
  return NoteStore.of({
    save: note => Effect.sync(() => void notes.set(note.id, note)),
    find: id => Effect.sync(() => Option.fromNullishOr(notes.get(id))),
    list: Effect.sync(() => [...notes.values()]),
    count: Effect.sync(() => notes.size),
    deleteExpired: now =>
      Effect.sync(() => {
        let deleted = 0;
        for (const note of notes.values()) {
          if (Date.parse(note.expiresAt) <= now.getTime()) deleted += Number(notes.delete(note.id));
        }
        return deleted;
      }),
  });
});

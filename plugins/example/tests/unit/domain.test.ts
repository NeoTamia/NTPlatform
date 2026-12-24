import { describe, expect, test } from "bun:test";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { NoteStoreInMemory } from "@/adapters/memory";
import { Notes } from "@/domain/notes";

const run = <A, E>(effect: Effect.Effect<A, E, Notes>) =>
  Effect.runPromise(
    effect.pipe(Effect.provide(Notes.layer().pipe(Layer.provide(NoteStoreInMemory))), Effect.provide(TestClock.layer()))
  );

describe("notes", () => {
  test("creates a note that expires after its TTL", () =>
    run(
      Effect.gen(function* () {
        const notes = yield* Notes;
        const note = yield* notes.create({ text: "  buy milk ", ttlSeconds: 60 });
        expect(note).toMatchObject({ text: "buy milk", createdAt: "1970-01-01T00:00:00.000Z" });
        expect(note.expiresAt).toBe("1970-01-01T00:01:00.000Z");
        expect(yield* notes.get(note.id)).toEqual(note);

        yield* TestClock.adjust("59 seconds");
        expect(yield* notes.cleanUp).toBe(0);
        yield* TestClock.adjust("1 second");
        expect(yield* notes.cleanUp).toBe(1);
        expect(yield* notes.list).toEqual([]);
        const missing = yield* Effect.flip(notes.get(note.id));
        expect(missing).toMatchObject({ _tag: "NoteNotFound", message: `No note "${note.id}"` });
      })
    ));
});

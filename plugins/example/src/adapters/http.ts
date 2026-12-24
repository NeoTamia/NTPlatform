/**
 * Driving adapter: the plugin's v1 HTTP API. The host serves it under
 * `/api/plugins/example/v1`, so the routes start at `/`.
 *
 * @module
 */
import { makeRunner, problemErrors, standard } from "@neotamia/ntplatform-http/plugin";
import { Cause, Effect, Schema, type Context } from "effect";
import { Elysia } from "elysia";
import { Notes } from "../domain/notes";

export const CreateNoteSchema = Schema.Struct({
  text: Schema.String.check(Schema.isBetweenLength(1, 500), Schema.isPattern(/\S/)),
  /** How long the note lives. */
  ttlSeconds: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 86_400 })),
});

export interface NotesApiOptions {
  /** Called with what broke a request; the client only gets a generic 500. */
  readonly onUnexpected?: (error: unknown) => void;
}

export const notesApiV1 = (services: Context.Context<Notes>, options: NotesApiOptions = {}) => {
  const onUnexpected = options.onUnexpected ?? (() => {});
  const run = makeRunner(services, { onDefect: cause => onUnexpected(Cause.squash(cause)) });
  return new Elysia()
    .use(problemErrors({ onUnexpected }))
    .get("/notes", {}, context =>
      run(
        context,
        Notes.use(notes => notes.list),
        {}
      )
    )
    .post("/notes", { body: standard(CreateNoteSchema) }, context =>
      run(
        context,
        Notes.use(notes => notes.create(context.body)).pipe(
          Effect.tap(() => Effect.sync(() => void (context.set.status = 201)))
        ),
        {}
      )
    )
    .get("/notes/:id", {}, context =>
      run(
        context,
        Notes.use(notes => notes.get(context.params.id)),
        { NoteNotFound: 404 }
      )
    );
};

/** Type of the v1 API, for an Eden client in the dashboard. */
export type NotesApiV1 = ReturnType<typeof notesApiV1>;

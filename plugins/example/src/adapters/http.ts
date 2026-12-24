/**
 * Driving adapter: the plugin's v1 HTTP API. The host serves it under
 * `/api/plugins/example/v1`, so the routes start at `/`.
 *
 * @module
 */
import type { Logger } from "@neotamia/ntplatform-sdk";
import { instanceOf } from "@neotamia/ntplatform-sdk/abilities";
import { makeRunner, problemErrors, standard, type RequestContext } from "@neotamia/ntplatform-sdk/http";
import { Cause, Effect, Schema, type Context } from "effect";
import { Elysia } from "elysia";
import type { NoteAction } from "../abilities";
import { NoteNotFound, Notes } from "../domain/notes";

export const CreateNoteSchema = Schema.Struct({
  text: Schema.String.check(Schema.isBetweenLength(1, 500), Schema.isPattern(/\S/)),
  /** How long the note lives. */
  ttlSeconds: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 86_400 })),
});

/** The caller may not do this: a CASL denial. */
export class Forbidden extends Schema.TaggedError<Forbidden>()("Forbidden", {}) {}

export interface NotesApiOptions {
  /** Context of a forwarded request (`Http.context`): who the caller is. */
  readonly context: (request: Request) => RequestContext | undefined;
  /** Where unexpected errors are logged when a request has no context. */
  readonly log: Logger;
}

export const notesApiV1 = (services: Context.Context<Notes>, { context: contextOf, log }: NotesApiOptions) => {
  const logFor = (request: Request) => contextOf(request)?.log ?? log;
  const unexpected = (request: Request, error: unknown) =>
    logFor(request).error("request failed", { errorType: errorTypeOf(error) });
  const run = makeRunner(services, { onDefect: (cause, route) => unexpected(route.request, Cause.squash(cause)) });
  /**
   * The caller's ability, once checked that it allows `action` on some notes. Rules may depend on
   * the note (conditions on its fields): each note is then checked on its own below.
   */
  const abilityTo = (request: Request, action: NoteAction) =>
    Effect.suspend(() => {
      const ability = contextOf(request)?.ability;
      return ability?.can(action, "Note") ? Effect.succeed(ability) : Effect.fail(new Forbidden());
    });

  return new Elysia()
    .use(
      problemErrors({
        onUnexpected: (error, requestId) => log.error("request failed", { errorType: errorTypeOf(error), requestId }),
      })
    )
    .get("/notes", {}, context =>
      run(
        context,
        Effect.gen(function* () {
          const ability = yield* abilityTo(context.request, "read");
          const notes = yield* Notes.use(service => service.list);
          // Only the notes this caller may read, not every note once it may read one.
          return notes.filter(note => ability.can("read", instanceOf("Note", note)));
        }),
        { Forbidden: 403 }
      )
    )
    .post("/notes", { body: standard(CreateNoteSchema) }, context =>
      run(
        context,
        // A note that does not exist yet has no fields to match: `create` is checked on the type.
        abilityTo(context.request, "create").pipe(
          Effect.andThen(Notes.use(notes => notes.create(context.body))),
          Effect.tap(() => Effect.sync(() => void (context.set.status = 201)))
        ),
        {
          Forbidden: 403,
          NoteLimitReached: { status: 409, detail: error => `A note store holds at most ${error.limit} notes` },
        }
      )
    )
    .get("/notes/:id", {}, context =>
      run(
        context,
        Effect.gen(function* () {
          const ability = yield* abilityTo(context.request, "read");
          const note = yield* Notes.use(notes => notes.get(context.params.id));
          // A note the caller may not read answers like a missing one: it does not learn it exists.
          if (!ability.can("read", instanceOf("Note", note))) return yield* new NoteNotFound({ id: note.id });
          return note;
        }),
        { Forbidden: 403, NoteNotFound: 404 }
      )
    );
};

/** Type of the v1 API, for an Eden client in the dashboard. */
export type NotesApiV1 = ReturnType<typeof notesApiV1>;

function errorTypeOf(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

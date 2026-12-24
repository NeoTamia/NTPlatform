/**
 * Driving adapter: the plugin's v1 HTTP API. The host serves it under
 * `/api/plugins/example/v1`, so the routes start at `/`.
 *
 * @module
 */
import type { Logger } from "@neotamia/ntplatform-sdk";
import { makeRunner, problemErrors, standard, type RequestContext } from "@neotamia/ntplatform-sdk/http";
import { Cause, Effect, Schema, type Context } from "effect";
import { Elysia } from "elysia";
import type { NoteAction } from "../abilities";
import { Notes } from "../domain/notes";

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
  /** Fails unless the host's ability for this request allows `action` on notes. */
  const authorize = (request: Request, action: NoteAction) =>
    Effect.suspend(() =>
      contextOf(request)?.ability.can(action, "Note") ? Effect.void : Effect.fail(new Forbidden())
    );

  return new Elysia()
    .use(
      problemErrors({
        onUnexpected: (error, requestId) => log.error("request failed", { errorType: errorTypeOf(error), requestId }),
      })
    )
    .get("/notes", {}, context =>
      run(context, authorize(context.request, "read").pipe(Effect.andThen(Notes.use(notes => notes.list))), {
        Forbidden: 403,
      })
    )
    .post("/notes", { body: standard(CreateNoteSchema) }, context =>
      run(
        context,
        authorize(context.request, "create").pipe(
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
        authorize(context.request, "read").pipe(Effect.andThen(Notes.use(notes => notes.get(context.params.id)))),
        { Forbidden: 403, NoteNotFound: 404 }
      )
    );
};

/** Type of the v1 API, for an Eden client in the dashboard. */
export type NotesApiV1 = ReturnType<typeof notesApiV1>;

function errorTypeOf(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

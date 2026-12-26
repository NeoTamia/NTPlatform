/**
 * Glue between Elysia (driving HTTP adapter) and Effect (domain).
 *
 * `makeRunner` runs a domain Effect inside a route and maps each typed failure to an RFC 9457
 * problem. The problem table must be exhaustive: adding an error to the domain without giving it
 * a status does not compile. A defect or an interruption answers a generic 500 that leaks nothing.
 *
 * An error's `message` never becomes the public `detail`: messages are written for logs and may
 * name internal resources. A tag that should explain the occurrence to the client says so in its
 * table entry: `{ status: 409, detail: error => ... }`.
 *
 * @module
 */
import { Cause, Context, Effect, Exit, Result, type ManagedRuntime } from "effect";
import { problem, type ElysiaStatus, type NumericStatus } from "elysia";
import type { ProblemResponseBody } from "elysia/error";
import { problemNames, type ProblemCode, type ProblemType } from "./names";

/** Members of every problem built here, on top of `status`. A type, so that it is a record. */
export type ProblemExtension<Tag extends string> = {
  readonly type: ProblemType<Tag>;
  readonly code: ProblemCode<Tag>;
  readonly title: string;
  /** Only when the table entry gives one: RFC 9457 `detail` is specific to this occurrence. */
  readonly detail?: string | undefined;
  readonly requestId: string | undefined;
};

/** Problem response of one tag with one status, as Elysia and Eden type it. */
export type ProblemResponse<Status extends number, Tag extends string, Extensions = {}> = ElysiaStatus<
  NumericStatus<Status>,
  ProblemResponseBody<NumericStatus<Status>, ProblemExtension<Tag> & Extensions>
>;

type Tagged = { readonly _tag: string };

/**
 * Tags the host and Elysia answer with on their own. A plugin cannot reuse them: a client could
 * not tell its `NOT_FOUND` from an unknown route.
 */
export type ReservedTag = "InternalError" | "ValidationError" | "ParseError" | "NotFound";

/** How one failure becomes a problem: its status, and optionally a `detail` and extension members. */
export interface ProblemSpec<E> {
  readonly status: number;
  readonly detail?: (error: E) => string;
  readonly extensions?: (error: E) => Readonly<Record<string, unknown>>;
}

/** One entry per error tag of the Effect, no more, no less: a status, or a {@link ProblemSpec}. */
export type ProblemTable<E extends Tagged> = {
  readonly [Tag in E["_tag"]]: number | ProblemSpec<Extract<E, { readonly _tag: Tag }>>;
};

type StatusOf<Entry> = Entry extends number
  ? Entry
  : Entry extends { readonly status: infer S extends number }
    ? S
    : never;
type ExtensionsOf<Entry> = Entry extends { readonly extensions: (error: never) => infer X } ? X : {};

/** Response of each failure of `E`: its status, its literal `type` and `code`, and its extensions. */
type ErrorResponseMap<E extends Tagged, M extends ProblemTable<E>> = {
  [Tag in E["_tag"]]: ProblemResponse<StatusOf<M[Tag]>, Tag, ExtensionsOf<M[Tag]>>;
};
/** Union of those responses: Eden narrows `error.value.code` on `error.status`. */
export type ErrorResponses<E extends Tagged, M extends ProblemTable<E>> = ErrorResponseMap<E, M>[E["_tag"]];

/** The generic 500 that answers a defect or an interruption. */
export type InternalErrorResponse = ProblemResponse<500, "InternalError">;

/** Builds a problem for a tag outside any Effect, for example in a gate or an `onError` hook. */
export const problemOf = <const Status extends number, const Tag extends string, const Extensions extends object = {}>(
  status: Status,
  tag: Tag,
  requestId: string | undefined,
  options: { readonly detail?: string | undefined; readonly extensions?: Extensions } = {}
): ProblemResponse<Status, Tag, Extensions> => {
  // Without extensions, `Extensions` is `{}`, which the empty object is.
  const extensions = options.extensions ?? ({} as Extensions);
  // Extensions come first: they cannot override the members every problem relies on.
  const body: ProblemExtension<Tag> & Extensions & { detail?: string } = {
    ...extensions,
    ...problemNames(tag),
    requestId,
  };
  // Elysia expects an absent detail under exactOptionalPropertyTypes. Drop any
  // detail supplied by extensions when the problem table did not opt in.
  if (options.detail === undefined) delete body.detail;
  else body.detail = options.detail;
  return problem<Status, ProblemExtension<Tag> & Extensions>(status, body);
};

/** What the runner reads from the Elysia context. */
export interface RouteContext {
  readonly request: Request;
  readonly set: { readonly headers: Record<string, unknown> };
}

/**
 * Request id of the current request: the header the host set on the response, or, inside a
 * plugin's own Elysia instance, the one the host put on the forwarded request.
 */
export const requestIdOf = ({ request, set }: RouteContext): string | undefined => {
  const header = set.headers["x-request-id"];
  return typeof header === "string" ? header : (request.headers.get("x-request-id") ?? undefined);
};

export interface RunnerOptions {
  /** Called with the cause of a defect or an interruption, for logging. Its details never reach the client. */
  readonly onDefect?: (cause: Cause.Cause<unknown>, context: RouteContext) => void;
}

/**
 * Binds a runner to what provides the domain services: a `ManagedRuntime` in a host, or the
 * `Context` a plugin captured with `Effect.context()` in its `enable`.
 */
export const makeRunner = <R>(
  services: ManagedRuntime.ManagedRuntime<R, never> | Context.Context<R>,
  options: RunnerOptions = {}
) => {
  const runExit = <A, E>(effect: Effect.Effect<A, E, R>): Promise<Exit.Exit<A, E>> =>
    Context.isContext(services) ? Effect.runPromiseExitWith(services)(effect) : services.runPromiseExit(effect);

  return async <A, E extends Tagged, const M extends ProblemTable<E>>(
    context: RouteContext,
    effect: Effect.Effect<A, E, R>,
    table: M & {
      readonly [Extra in Exclude<keyof M, E["_tag"]>]: never;
    } & { readonly [Reserved in Extract<keyof M, ReservedTag>]: never }
  ): Promise<A | ErrorResponses<E, M> | InternalErrorResponse> => {
    const exit = await runExit(effect);
    if (Exit.isSuccess(exit)) return exit.value;
    const failure = Cause.findError(exit.cause);
    if (Result.isFailure(failure)) {
      options.onDefect?.(exit.cause, context);
      return problemOf(500, "InternalError", requestIdOf(context));
    }
    const error = failure.success;
    // Bracket access: `bun lint` flags `._tag` even though the configuration allows `_tag`.
    const tag: E["_tag"] = error["_tag"];
    // The table is indexed by the failure's own tag, so the entry describes this very error; the
    // mapped type cannot express that link, hence the widening to `ProblemSpec<E>`.
    const entry = table[tag] as number | ProblemSpec<E>;
    const spec = typeof entry === "number" ? { status: entry } : entry;
    const response = problemOf(spec.status, tag, requestIdOf(context), {
      detail: spec.detail?.(error),
      extensions: spec.extensions?.(error) ?? {},
    });
    // `ErrorResponses` pairs each tag with its entry's status and extensions at the type level;
    // at runtime the problem is built from that same entry, which TS cannot follow through the
    // widened `spec`.
    return response as unknown as ErrorResponses<E, M>;
  };
};

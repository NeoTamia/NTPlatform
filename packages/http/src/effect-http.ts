/**
 * Glue between Elysia (driving HTTP adapter) and Effect (domain).
 *
 * `makeRunner` runs a domain Effect inside a route and maps each typed failure to an RFC 9457
 * problem with its HTTP status. The status map must be exhaustive: adding an error to the domain
 * without giving it a status does not compile. A defect or an interruption answers a generic 500
 * that leaks nothing, even inside a plugin's own Elysia instance.
 *
 * @module
 */
import { Cause, Context, Effect, Exit, Result, type ManagedRuntime } from "effect";
import { problem, type ElysiaStatus, type NumericStatus } from "elysia";
import type { ProblemResponseBody } from "elysia/error";

/** Splits a tag on capitals, at the type level: `NotConfigured` → `_not_configured` with `_`. */
type Words<S extends string, Sep extends string> = S extends `${infer Head}${infer Tail}`
  ? `${Head extends Lowercase<Head> ? Head : `${Sep}${Lowercase<Head>}`}${Words<Tail, Sep>}`
  : "";
type Trim<S extends string, Sep extends string> = S extends `${Sep}${infer Rest}` ? Rest : S;
/** `NotConfigured` → `NOT_CONFIGURED`: the stable token clients dispatch on (`code` extension). */
export type ProblemCode<Tag extends string> = Uppercase<Trim<Words<Tag, "_">, "_">>;
/** `NotConfigured` → `not-configured`: the problem type, a relative URI reference. */
export type ProblemType<Tag extends string> = Trim<Words<Tag, "-">, "-">;

/**
 * Runtime twin of the two types above; the tests check that both agree. Tags are PascalCase
 * words: `UnknownPlugin` gives `UNKNOWN_PLUGIN`, `unknown-plugin` and "Unknown plugin".
 */
export const problemNames = <Tag extends string>(
  tag: Tag
): { readonly type: ProblemType<Tag>; readonly code: ProblemCode<Tag>; readonly title: string } => {
  const words = tag.split(/(?=[A-Z])/).map(word => word.toLowerCase());
  return {
    // String methods return `string`: the literals come from the types above.
    type: words.join("-") as ProblemType<Tag>,
    code: words.join("_").toUpperCase() as ProblemCode<Tag>,
    title: words.join(" ").replace(/^./, first => first.toUpperCase()),
  };
};

/** Members of every problem built here, on top of `status`. */
export interface ProblemExtension<Tag extends string> {
  readonly type: ProblemType<Tag>;
  readonly code: ProblemCode<Tag>;
  readonly title: string;
  /** Only when the error carries a message: RFC 9457 `detail` is specific to this occurrence. */
  readonly detail?: string | undefined;
  readonly requestId: string | undefined;
}

/** Problem response of one tag with one status, as Elysia and Eden type it. */
export type ProblemResponse<Status extends number, Tag extends string> = ElysiaStatus<
  NumericStatus<Status>,
  ProblemResponseBody<NumericStatus<Status>, ProblemExtension<Tag>>
>;

type Tagged = { readonly _tag: string };

/** One HTTP status per error tag of the Effect, no more, no less. */
export type StatusMap<E extends Tagged> = {
  readonly [Tag in E["_tag"]]: number;
};

/** Response of each failure of `E`: its status and its literal `type` and `code`. */
type ErrorResponseMap<E extends Tagged, M extends StatusMap<E>> = {
  [Tag in E["_tag"]]: ProblemResponse<M[Tag], Tag>;
};
/** Union of those responses: Eden narrows `error.value.code` on `error.status`. */
export type ErrorResponses<E extends Tagged, M extends StatusMap<E>> = ErrorResponseMap<E, M>[E["_tag"]];

/** The generic 500 that answers a defect or an interruption. */
export type InternalErrorResponse = ProblemResponse<500, "InternalError">;

/** Builds the problem of one failure; generic over the tag so TS keeps status and code together. */
const respond = <E extends Tagged, M extends StatusMap<E>, Tag extends E["_tag"]>(
  statuses: M,
  tag: Tag,
  detail: string | undefined,
  requestId: string | undefined
): ErrorResponseMap<E, M>[Tag] => problem(statuses[tag], { ...problemNames(tag), detail, requestId });

/** Builds a problem for a tag outside any Effect, for example in a gate or an `onError` hook. */
export const problemOf = <const Status extends number, const Tag extends string>(
  status: Status,
  tag: Tag,
  requestId: string | undefined,
  detail?: string
): ProblemResponse<Status, Tag> => problem(status, { ...problemNames(tag), detail, requestId });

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

  return async <A, E extends Tagged, const M extends StatusMap<E>>(
    context: RouteContext,
    effect: Effect.Effect<A, E, R>,
    errors: M & { readonly [Extra in Exclude<keyof M, E["_tag"]>]: never }
  ): Promise<A | ErrorResponses<E, M> | InternalErrorResponse> => {
    const exit = await runExit(effect);
    if (Exit.isSuccess(exit)) return exit.value;
    const failure = Cause.findError(exit.cause);
    if (Result.isFailure(failure)) {
      options.onDefect?.(exit.cause, context);
      return problemOf(500, "InternalError", requestIdOf(context));
    }
    const error = failure.success;
    return respond<E, M, E["_tag"]>(
      errors,
      // Bracket access: `bun lint` flags `._tag` even though the configuration allows `_tag`.
      error["_tag"],
      error instanceof Error && error.message ? error.message : undefined,
      requestIdOf(context)
    );
  };
};

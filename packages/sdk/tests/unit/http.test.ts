import { describe, expect, test } from "bun:test";
import { treaty } from "@elysia/eden";
import { Context, Effect, Layer, ManagedRuntime, Schema } from "effect";
import { Elysia, problem, status } from "elysia";
import { makeRunner, problemErrors, problemNames, standard, type ProblemCode, type ProblemType } from "@/http/index";

// ---- Domain (hexagon core) -------------------------------------------------
class NotConfigured extends Schema.TaggedError<NotConfigured>()("NotConfigured", {}) {
  override get message() {
    return "the secret table is empty";
  }
}
class ChannelNotFound extends Schema.TaggedError<ChannelNotFound>()("ChannelNotFound", {
  channelId: Schema.String,
}) {}

const Message = Schema.Struct({
  key: Schema.String,
  template: Schema.NonEmptyString,
  channelId: Schema.optional(Schema.String),
});
type Message = typeof Message.Type;
const MessageInput = Schema.Struct({ template: Schema.NonEmptyString, channelId: Schema.optional(Schema.String) });

class Messages extends Context.Service<
  Messages,
  {
    readonly find: (key: string) => Effect.Effect<Message, NotConfigured>;
    readonly save: (message: Message) => Effect.Effect<Message, ChannelNotFound>;
  }
>()("test/Messages") {}

// ---- Driven adapter --------------------------------------------------------
const MessagesInMemory = Layer.sync(Messages, () => {
  const rows = new Map<string, Message>();
  return {
    find: key => {
      const row = rows.get(key);
      return row ? Effect.succeed(row) : Effect.fail(new NotConfigured());
    },
    save: message =>
      message.channelId === "missing"
        ? Effect.fail(new ChannelNotFound({ channelId: message.channelId }))
        : Effect.sync(() => (rows.set(message.key, message), message)),
  };
});

// ---- Driving adapter: a plugin's own Elysia instance -----------------------
const defects: unknown[] = [];
const run = makeRunner(Effect.runSync(Effect.context<Messages>().pipe(Effect.provide(MessagesInMemory))), {
  onDefect: cause => defects.push(cause),
});

const app = new Elysia()
  .use(problemErrors())
  .get("/messages/:key", {}, context =>
    run(
      context,
      Messages.use(messages => messages.find(context.params.key)),
      { NotConfigured: 404 }
    )
  )
  .put("/messages/:key", { body: standard(MessageInput) }, context =>
    run(
      context,
      Messages.use(messages => messages.save({ key: context.params.key, ...context.body })),
      {
        ChannelNotFound: {
          status: 409,
          detail: error => `Channel ${error.channelId} does not exist`,
          extensions: error => ({ channelId: error.channelId }),
        },
      }
    )
  )
  .get("/boom", {}, context => run(context, Effect.die(new Error("secret bug")), {}))
  .get("/thrown-status", () => {
    throw status(418, "teapot");
  })
  .get("/thrown-problem", () => {
    throw problem(409, { type: "busy", code: "BUSY", title: "Busy" });
  });

const api = treaty(app);

describe("Effect to RFC 9457", () => {
  test("typed success and typed errors through Eden", async () => {
    const missing = await api.messages({ key: "1" }).get({ headers: { "x-request-id": "from-host" } });
    expect(missing.status).toBe(404);
    expect(missing.response.headers.get("content-type")).toStartWith("application/problem+json");
    if (missing.error?.status !== 404) throw new Error("expected a 404");
    // Literal types, narrowed on the status: a typo here would not compile.
    const type: "not-configured" = missing.error.value.type;
    const code: "NOT_CONFIGURED" = missing.error.value.code;
    // No `detail`: the error's message is not public.
    expect(missing.error.value).toEqual({ type, code, title: "Not configured", status: 404, requestId: "from-host" });

    const saved = await api.messages({ key: "1" }).put({ template: "Hello {user}" });
    expect(saved.data).toEqual({ key: "1", template: "Hello {user}" });

    const conflict = await api.messages({ key: "1" }).put({ template: "x", channelId: "missing" });
    if (conflict.error?.status !== 409) throw new Error("expected a 409");
    const conflictCode: "CHANNEL_NOT_FOUND" = conflict.error.value.code;
    const channelId: string = conflict.error.value.channelId;
    expect({ conflictCode, channelId }).toEqual({ conflictCode: "CHANNEL_NOT_FOUND", channelId: "missing" });
    expect(conflict.error.value.type).toBe("channel-not-found");
    expect(conflict.error.value.detail).toBe("Channel missing does not exist");
  });

  test("Elysia validates with the Effect schema, without echoing the body", async () => {
    const empty = await api.messages({ key: "1" }).put({ template: "" });
    expect(empty.status).toBe(422);
    expect(empty.response.headers.get("content-type")).toStartWith("application/problem+json");
    expect(empty.error?.value).toMatchObject({ code: "VALIDATION_ERROR", on: "body", property: "/template" });
    expect(empty.error?.value).not.toHaveProperty("found");
    // @ts-expect-error `templat` is not a field of the body: Eden sees the Effect schema.
    const typo = () => api.messages({ key: "1" }).put({ templat: "x" });
    expect(typo).toBeFunction();
  });

  test("a defect answers a generic 500 that leaks nothing", async () => {
    const boom = await api.boom.get();
    expect(boom.status).toBe(500);
    if (boom.error?.status !== 500) throw new Error("expected a 500");
    expect(boom.error.value).toMatchObject({ code: "INTERNAL_ERROR", type: "internal-error", title: "Internal error" });
    expect(JSON.stringify(boom.error.value)).not.toContain("secret");
    expect(defects).toHaveLength(1);
  });

  test("a thrown status() or problem() keeps its answer", async () => {
    const teapot = await app.handle(new Request("http://localhost/thrown-status"));
    expect(teapot.status).toBe(418);
    expect(await teapot.text()).toBe("teapot");
    const busy = await app.handle(new Request("http://localhost/thrown-problem"));
    expect(busy.status).toBe(409);
    expect(await busy.json()).toMatchObject({ code: "BUSY", status: 409 });
  });

  test("the table must be exhaustive and cannot reuse a framework tag", () => {
    const find = Messages.use(messages => messages.find("1"));
    const context = { request: new Request("http://localhost"), set: { headers: {} } };
    class NotFound extends Schema.TaggedError<NotFound>()("NotFound", {}) {}
    const calls = [
      // @ts-expect-error NotConfigured has no status.
      () => run(context, find, {}),
      // @ts-expect-error ChannelNotFound is not an error of `find`.
      () => run(context, find, { NotConfigured: 404, ChannelNotFound: 409 }),
      // @ts-expect-error `NotFound` is the tag of unknown routes.
      () => run(context, Effect.fail(new NotFound()), { NotFound: 404 }),
    ];
    expect(calls).toHaveLength(3);
  });

  test("runs on a ManagedRuntime too", async () => {
    const runtime = ManagedRuntime.make(MessagesInMemory);
    const response = await makeRunner(runtime)(
      { request: new Request("http://localhost"), set: { headers: { "x-request-id": "host" } } },
      Messages.use(messages => messages.find("nope")),
      { NotConfigured: 404 }
    );
    expect(response).toMatchObject({ status: 404, response: { code: "NOT_CONFIGURED", requestId: "host" } });
    await runtime.dispose();
  });
});

describe("problem names", () => {
  test("agree with their types", () => {
    const type: ProblemType<"UnknownApiVersion"> = "unknown-api-version";
    const code: ProblemCode<"UnknownApiVersion"> = "UNKNOWN_API_VERSION";
    expect(problemNames("UnknownApiVersion")).toEqual({ type, code, title: "Unknown api version" });
  });

  test("keep acronyms in one word", () => {
    const type: ProblemType<"HTTPError"> = "http-error";
    const code: ProblemCode<"HTTPError"> = "HTTP_ERROR";
    expect(problemNames("HTTPError")).toEqual({ type, code, title: "HTTP error" });
    const nested: ProblemCode<"InvalidURLPath"> = "INVALID_URL_PATH";
    expect(problemNames("InvalidURLPath")).toMatchObject({ code: nested, title: "Invalid URL path" });
    const digits: ProblemCode<"Version2Missing"> = "VERSION2_MISSING";
    expect(problemNames("Version2Missing").code).toBe(digits);
  });
});

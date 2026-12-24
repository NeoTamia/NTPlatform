import { describe, expect, test } from "bun:test";
import { treaty } from "@elysia/eden";
import { Context, Effect, Layer, ManagedRuntime, Schema } from "effect";
import { Elysia } from "elysia";
import { makeRunner, problemNames, type ProblemCode, type ProblemType } from "@/effect-http";
import { standard } from "@/plugin";

// ---- Domain (hexagon core) -------------------------------------------------
class NotConfigured extends Schema.TaggedError<NotConfigured>()("NotConfigured", {}) {}
class ChannelNotFound extends Schema.TaggedError<ChannelNotFound>()("ChannelNotFound", {
  channelId: Schema.String,
}) {
  override get message() {
    return `Channel ${this.channelId} does not exist`;
  }
}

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

// ---- Driving adapter: a plugin's own Elysia instance, with no error hook ---
const defects: unknown[] = [];
const run = makeRunner(Effect.runSync(Effect.context<Messages>().pipe(Effect.provide(MessagesInMemory))), {
  onDefect: cause => defects.push(cause),
});

const app = new Elysia()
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
      { ChannelNotFound: 409 }
    )
  )
  .get("/boom", {}, context => run(context, Effect.die(new Error("secret bug")), {}));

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
    expect(missing.error.value).toEqual({ type, code, title: "Not configured", status: 404, requestId: "from-host" });

    const saved = await api.messages({ key: "1" }).put({ template: "Hello {user}" });
    expect(saved.data).toEqual({ key: "1", template: "Hello {user}" });

    const conflict = await api.messages({ key: "1" }).put({ template: "x", channelId: "missing" });
    if (conflict.error?.status !== 409) throw new Error("expected a 409");
    const conflictCode: "CHANNEL_NOT_FOUND" = conflict.error.value.code;
    expect(conflictCode).toBe("CHANNEL_NOT_FOUND");
    expect(conflict.error.value.type).toBe("channel-not-found");
    expect(conflict.error.value.detail).toBe("Channel missing does not exist");
  });

  test("Elysia validates with the Effect schema", async () => {
    const empty = await api.messages({ key: "1" }).put({ template: "" });
    expect(empty.status).toBe(422);
    expect(empty.response.headers.get("content-type")).toStartWith("application/problem+json");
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

  test("the status map must be exhaustive", () => {
    const find = Messages.use(messages => messages.find("1"));
    const context = { request: new Request("http://localhost"), set: { headers: {} } };
    const calls = [
      // @ts-expect-error NotConfigured has no status.
      () => run(context, find, {}),
      // @ts-expect-error ChannelNotFound is not an error of `find`.
      () => run(context, find, { NotConfigured: 404, ChannelNotFound: 409 }),
    ];
    expect(calls).toHaveLength(2);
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

  test("names agree with their types", () => {
    const names = problemNames("UnknownApiVersion");
    const type: ProblemType<"UnknownApiVersion"> = "unknown-api-version";
    const code: ProblemCode<"UnknownApiVersion"> = "UNKNOWN_API_VERSION";
    expect(names).toEqual({ type, code, title: "Unknown api version" });
  });
});

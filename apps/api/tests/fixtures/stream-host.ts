/**
 * A host that listens on a free port, with one plugin whose response stream fails with the text
 * given as the first argument: run in a process of its own, so that a test reads what the runtime
 * writes to stderr. Prints `{"port":<port>}` once it listens.
 */
import { definePlugin } from "@neotamia/ntplatform-sdk";
import { Http } from "@neotamia/ntplatform-sdk/http";
import { Effect } from "effect";
import { createHost } from "@/host";

const [secret = "", adminToken = ""] = process.argv.slice(2);

const streaming = definePlugin({
  id: "streaming",
  name: "Streaming",
  requires: [Http],
  enable: Effect.flatMap(Http, http =>
    http.mount(
      1,
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull() {
              // An upstream the stream relays broke, with a message that names a secret.
              throw new Error(secret);
            },
          })
        )
    )
  ),
});

const host = await createHost({ corsOrigins: [], adminToken, plugins: [streaming] });
host.app.listen({ hostname: "127.0.0.1", port: 0 }, () =>
  console.info(JSON.stringify({ port: host.app.server?.port }))
);

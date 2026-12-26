/**
 * A TCP proxy that can freeze: it keeps its connections open but stops passing bytes, as a network
 * that drops packets without resetting anything. Tests run a host through it to cut it from its
 * database or Redis without it noticing.
 *
 * @module
 */
import type { Socket } from "bun";

export interface FreezableProxy {
  readonly port: number;
  /** Holds every byte, both ways, until {@link thaw}. */
  readonly freeze: () => void;
  /** Delivers what was held, and passes bytes again. */
  readonly thaw: () => void;
  readonly stop: () => void;
}

interface Pipe {
  upstream?: Socket<undefined>;
  /** Bytes from the client, before the upstream connection is open or while frozen. */
  readonly toUpstream: Uint8Array[];
  /** Bytes from the upstream, while frozen. */
  readonly toClient: Uint8Array[];
}

export function freezableProxy(upstream: { readonly hostname: string; readonly port: number }): FreezableProxy {
  let frozen = false;
  const pipes = new Map<Socket<Pipe>, Pipe>();
  const flush = (client: Socket<Pipe>, pipe: Pipe) => {
    if (frozen) return;
    if (pipe.upstream) for (const chunk of pipe.toUpstream.splice(0)) pipe.upstream.write(chunk);
    for (const chunk of pipe.toClient.splice(0)) client.write(chunk);
  };
  const listener = Bun.listen<Pipe>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(client) {
        const pipe: Pipe = { toUpstream: [], toClient: [] };
        client.data = pipe;
        pipes.set(client, pipe);
        void Bun.connect({
          hostname: upstream.hostname,
          port: upstream.port,
          socket: {
            open(socket) {
              pipe.upstream = socket;
              flush(client, pipe);
            },
            data(_, chunk) {
              pipe.toClient.push(new Uint8Array(chunk));
              flush(client, pipe);
            },
            close() {
              client.end();
            },
          },
        });
      },
      data(client, chunk) {
        client.data.toUpstream.push(new Uint8Array(chunk));
        flush(client, client.data);
      },
      close(client) {
        client.data.upstream?.end();
        pipes.delete(client);
      },
    },
  });
  return {
    port: listener.port,
    freeze: () => {
      frozen = true;
    },
    thaw: () => {
      frozen = false;
      for (const [client, pipe] of pipes) flush(client, pipe);
    },
    stop: () => listener.stop(true),
  };
}

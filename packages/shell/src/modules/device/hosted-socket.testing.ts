import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo, Socket as Tcp } from "node:net";
import { DeviceRpcs } from "@gram/contracts/host";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as RpcClient from "effect/rpc/RpcClient";
import type { RpcClientError } from "effect/rpc/RpcClientError";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

const CLOSE = 0x88;
const TEXT = 0x81;
const BINARY = 0x82;

const frame = (opcode: number, body: Uint8Array): Buffer => {
  const head =
    body.length < 126
      ? Buffer.from([opcode, body.length])
      : Buffer.from([opcode, 126, body.length >> 8, body.length & 0xff]);
  return Buffer.concat([head, body]);
};

const readsMaskedFrames = (message: (body: Buffer) => void) => {
  let held = Buffer.alloc(0);
  return (chunk: Buffer): void => {
    held = Buffer.concat([held, chunk]);
    while (held.length >= 2) {
      const short = held[1]! & 0x7f;
      if (short === 127) throw new Error("A longer frame than a test sends");
      const start = short === 126 ? 4 : 2;
      if (held.length < start) return;
      const length = short === 126 ? held.readUInt16BE(2) : short;
      const end = start + 4 + length;
      if (held.length < end) return;
      const mask = held.subarray(start, start + 4);
      const body = Buffer.from(held.subarray(start + 4, end)).map(
        (byte, at) => byte ^ mask[at % 4]!,
      );
      if (held[0] === TEXT || held[0] === BINARY) message(Buffer.from(body));
      held = held.subarray(end);
    }
  };
};

export interface WireConnection {
  /** The control plane's client on this connection. */
  readonly client: Effect.Effect<
    RpcClient.FromGroup<typeof DeviceRpcs, RpcClientError>,
    never,
    Scope.Scope
  >;
  /** What the device sent on it, as text, the answers to pings left out. */
  readonly heard: ReadonlyArray<string>;
  /** Closes it as a WebSocket does, with a code or, as the protocol allows, without one. */
  readonly close: (code?: number) => void;
  readonly reset: () => void;
  /** The TCP connection ends with no word of the WebSocket's. */
  readonly cut: () => void;
  /** Nothing passes any more, and the device isn't told. */
  readonly goSilent: () => void;
}

const connectionOver = (tcp: Tcp): WireConnection => {
  let silent = false;
  let inbound: ReadableStreamDefaultController<Uint8Array> | undefined;
  const heard: Array<string> = [];
  const read = readsMaskedFrames((body) => {
    if (silent) return;
    const text = body.toString("utf8");
    if (!text.includes('"Pong"')) heard.push(text);
    inbound?.enqueue(new Uint8Array(body));
  });
  tcp.on("data", read);
  const write = (data: Buffer) => {
    if (!silent && tcp.writable) tcp.write(data);
  };
  const client = Effect.gen(function* () {
    const socket = yield* Socket.fromTransformStream(
      Effect.sync(() => ({
        readable: new ReadableStream<Uint8Array>({
          start: (controller) => {
            inbound = controller;
            tcp.once("close", () => {
              if (inbound === controller) controller.close();
              inbound = undefined;
            });
          },
          cancel: () => {
            inbound = undefined;
          },
        }),
        writable: new WritableStream<Uint8Array>({ write: (body) => write(frame(TEXT, body)) }),
      })),
    );
    const protocol = yield* RpcClient.makeProtocolSocket({ retryPolicy: Schedule.recurs(0) }).pipe(
      Effect.provideService(Socket.Socket, socket),
      Effect.provide(RpcSerialization.layerNdjson),
    );
    return yield* RpcClient.make(DeviceRpcs).pipe(
      Effect.provideService(RpcClient.Protocol, protocol),
    );
  });
  return {
    client,
    heard,
    close: (code) =>
      void tcp.end(
        frame(CLOSE, code === undefined ? Buffer.alloc(0) : Buffer.from([code >> 8, code & 0xff])),
      ),
    reset: () => void tcp.resetAndDestroy(),
    cut: () => void tcp.end(),
    goSilent: () => {
      silent = true;
    },
  };
};

/**
 * A hosted server over real sockets, for how a device's connection can end on the wire: its
 * WebSocket frames are written by hand, so that a test can also close without a code, reset, cut
 * or say nothing at all. It takes dials, or refuses them with `refuse`'s status.
 */
export const hostedSocketServer = async () => {
  const state: { refuse: number | undefined } = { refuse: undefined };
  const connections: Array<WireConnection> = [];
  const open = new Set<Tcp>();
  const server = createServer();
  server.on("upgrade", (request, stream) => {
    const tcp = stream as Tcp;
    tcp.on("error", () => undefined);
    tcp.on("end", () => tcp.end());
    open.add(tcp);
    tcp.once("close", () => open.delete(tcp));
    if (state.refuse !== undefined) {
      tcp.end(`HTTP/1.1 ${state.refuse} refused\r\ncontent-length: 0\r\nconnection: close\r\n\r\n`);
      return;
    }
    const accept = createHash("sha1")
      .update(`${String(request.headers["sec-websocket-key"])}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    tcp.write(
      `HTTP/1.1 101 Switching Protocols\r\nconnection: Upgrade\r\nupgrade: websocket\r\nsec-websocket-accept: ${accept}\r\n\r\n`,
    );
    connections.push(connectionOver(tcp));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return {
    state,
    port,
    connections,
    close: () => {
      for (const tcp of open) tcp.destroy();
      server.close();
    },
  };
};

const RELAY = `
const net = require("node:net");
const relay = net.createServer((near) => {
  const far = net.connect(Number(process.argv[1]), "127.0.0.1");
  near.pipe(far).pipe(near);
  near.on("error", () => {});
  far.on("error", () => {});
});
relay.listen(0, "127.0.0.1", () => console.log(relay.address().port));
`;

/** A process of its own in front of a port, to kill with a connection under way. */
export const relayProcess = async (port: number) => {
  const child = spawn(process.execPath, ["-e", RELAY, String(port)], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  const [said] = (await once(child.stdout, "data")) as [Buffer];
  return { port: Number(said.toString()), crash: () => void child.kill("SIGKILL") };
};

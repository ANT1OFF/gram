import { connect, type Socket } from "node:net";
import { join } from "node:path";

/**
 * A Wayland client that asks the compositor, through `ext-idle-notify-v1`, to say when the seat
 * has been idle for a while and when it is used again. Electron can't tell idle time under Wayland
 * (it reads 0), and a compositor without the protocol is told apart by `onUnsupported`.
 */

const DISPLAY = 1;
const REGISTRY = 2;
const SYNC = 3;
const NOTIFIER = 4;
const SEAT = 5;
const NOTIFICATION = 6;

/** One request: the object, the opcode and the arguments, 4-byte aligned. */
export function message(object: number, opcode: number, body: Buffer = Buffer.alloc(0)): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32LE(object, 0);
  header.writeUInt32LE(((8 + body.length) << 16) | opcode, 4);
  return Buffer.concat([header, body]);
}

export const uint = (value: number): Buffer => {
  const out = Buffer.alloc(4);
  out.writeUInt32LE(value >>> 0, 0);
  return out;
};

/** A Wayland string: its length with the NUL, the bytes, the NUL, padded to 4. */
export function string(value: string): Buffer {
  const bytes = Buffer.from(`${value}\0`, "utf8");
  const padded = Buffer.alloc(Math.ceil(bytes.length / 4) * 4);
  bytes.copy(padded);
  return Buffer.concat([uint(bytes.length), padded]);
}

/** An event read off the socket. */
export interface WireEvent {
  readonly object: number;
  readonly opcode: number;
  readonly body: Buffer;
}

/** The whole events at the head of `buffer`, and what is left of a partial one. */
export function readEvents(buffer: Buffer): {
  readonly events: WireEvent[];
  readonly rest: Buffer;
} {
  const events: WireEvent[] = [];
  let at = 0;
  while (buffer.length - at >= 8) {
    const object = buffer.readUInt32LE(at);
    const word = buffer.readUInt32LE(at + 4);
    const size = word >>> 16;
    if (size < 8 || buffer.length - at < size) break;
    events.push({ object, opcode: word & 0xffff, body: buffer.subarray(at + 8, at + size) });
    at += size;
  }
  return { events, rest: buffer.subarray(at) };
}

/** A `wl_registry.global` event's name, interface and version. */
export function readGlobal(
  body: Buffer,
): { readonly name: number; readonly iface: string; readonly version: number } | undefined {
  if (body.length < 8) return undefined;
  const name = body.readUInt32LE(0);
  const length = body.readUInt32LE(4);
  const padded = Math.ceil(length / 4) * 4;
  if (length === 0 || body.length < 8 + padded + 4) return undefined;
  const iface = body.subarray(8, 8 + length - 1).toString("utf8");
  return { name, iface, version: body.readUInt32LE(8 + padded) };
}

const bind = (name: number, iface: string, version: number, id: number): Buffer =>
  message(REGISTRY, 0, Buffer.concat([uint(name), string(iface), uint(version), uint(id)]));

/** The compositor's socket for this session, when the app runs under Wayland. */
export const waylandSocket = (
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined => {
  const display = env["WAYLAND_DISPLAY"];
  if (display === undefined || display === "") return undefined;
  if (display.startsWith("/")) return display;
  const runtime = env["XDG_RUNTIME_DIR"];
  return runtime === undefined ? undefined : join(runtime, display);
};

export interface IdleWatch {
  readonly stop: () => void;
}

/**
 * Tells `onIdle` when the seat has been idle for `timeoutMs` and `onActive` when it is used again,
 * until stopped. `onUnsupported` when the compositor doesn't offer the protocol or the socket fails.
 */
export function watchWaylandIdle(
  socketPath: string,
  timeoutMs: number,
  handlers: {
    readonly onIdle: () => void;
    readonly onActive: () => void;
    readonly onUnsupported: (why: string) => void;
  },
  open: (path: string) => Socket = (path) => connect(path),
): IdleWatch {
  const socket = open(socketPath);
  let pending: Buffer = Buffer.alloc(0);
  let notifier: { name: number; version: number } | undefined;
  let seat: { name: number; version: number } | undefined;
  let done = false;
  const give = (why: string) => {
    if (done) return;
    done = true;
    socket.destroy();
    handlers.onUnsupported(why);
  };
  socket.on("connect", () => {
    socket.write(
      Buffer.concat([message(DISPLAY, 1, uint(REGISTRY)), message(DISPLAY, 0, uint(SYNC))]),
    );
  });
  socket.on("data", (chunk: Buffer) => {
    const read = readEvents(Buffer.concat([pending, chunk]));
    pending = read.rest;
    for (const event of read.events) {
      if (event.object === DISPLAY && event.opcode === 0) give("the compositor refused a request");
      if (event.object === REGISTRY && event.opcode === 0) {
        const global = readGlobal(event.body);
        if (global?.iface === "ext_idle_notifier_v1") notifier = global;
        if (global?.iface === "wl_seat" && seat === undefined) seat = global;
      }
      if (event.object === SYNC && event.opcode === 0) {
        if (notifier === undefined || seat === undefined) {
          give("the compositor has no ext-idle-notify-v1");
          continue;
        }
        socket.write(
          Buffer.concat([
            bind(notifier.name, "ext_idle_notifier_v1", 1, NOTIFIER),
            bind(seat.name, "wl_seat", 1, SEAT),
            message(NOTIFIER, 1, Buffer.concat([uint(NOTIFICATION), uint(timeoutMs), uint(SEAT)])),
          ]),
        );
      }
      if (event.object === NOTIFICATION && event.opcode === 0) handlers.onIdle();
      if (event.object === NOTIFICATION && event.opcode === 1) handlers.onActive();
    }
  });
  socket.on("error", (error) => give(error.message));
  socket.on("close", () => give("the compositor closed the connection"));
  return {
    stop: () => {
      done = true;
      socket.destroy();
    },
  };
}

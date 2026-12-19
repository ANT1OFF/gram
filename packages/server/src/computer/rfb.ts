import net from "node:net";

/** Pointer buttons as RFB's mask bits. */
export const RFB_BUTTONS = {
  left: 1,
  middle: 2,
  right: 4,
  wheelUp: 8,
  wheelDown: 16,
} as const;

const clamp16 = (n: number) => Math.max(0, Math.min(0xffff, Math.round(n)));

/** RFB's PointerEvent: where the pointer is and which buttons are held. */
export const pointerEvent = (mask: number, x: number, y: number): Buffer => {
  const message = Buffer.alloc(6);
  message[0] = 5;
  message[1] = mask & 0xff;
  message.writeUInt16BE(clamp16(x), 2);
  message.writeUInt16BE(clamp16(y), 4);
  return message;
};

/** RFB's KeyEvent: one X keysym going down or up. */
export const keyEvent = (keysym: number, down: boolean): Buffer => {
  const message = Buffer.alloc(8);
  message[0] = 4;
  message[1] = down ? 1 : 0;
  message.writeUInt32BE(keysym >>> 0, 4);
  return message;
};

export interface RfbInput {
  readonly width: number;
  readonly height: number;
  pointer(mask: number, x: number, y: number): void;
  key(keysym: number, down: boolean): void;
  close(): void;
}

const HANDSHAKE_MS = 5_000;
const SECURITY_NONE = 1;

/**
 * The input half of an RFB (VNC) client, over a unix socket: it shakes hands with no
 * authentication, as a server reached only through a socket in the user's own runtime folder
 * allows, then sends pointer and key events. It asks for no frames, and drops what the server sends.
 */
export const connectRfbInput = (socketPath: string): Promise<RfbInput> =>
  new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let pending = Buffer.alloc(0);
    let settled = false;
    let want: { bytes: number; next: (chunk: Buffer) => void } | undefined;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    };
    const timer = setTimeout(
      () => fail(new Error("The screen's input didn't answer.")),
      HANDSHAKE_MS,
    );
    const pump = () => {
      while (want !== undefined && pending.length >= want.bytes) {
        const { bytes, next } = want;
        want = undefined;
        const chunk = pending.subarray(0, bytes);
        pending = pending.subarray(bytes);
        next(chunk);
      }
      if (settled) pending = Buffer.alloc(0);
    };
    const read = (bytes: number, next: (chunk: Buffer) => void) => {
      want = { bytes, next };
      pump();
    };
    socket.on("data", (chunk: Buffer) => {
      if (settled) return;
      pending = Buffer.concat([pending, chunk]);
      pump();
    });
    socket.on("error", (error) => fail(error));
    socket.on("close", () => fail(new Error("The screen's input closed.")));
    read(12, (version) => {
      if (!version.toString("latin1").startsWith("RFB 003.")) {
        fail(new Error("The screen's input speaks no RFB."));
        return;
      }
      socket.write("RFB 003.008\n");
      read(1, (count) => {
        const types = count[0] ?? 0;
        if (types === 0) {
          fail(new Error("The screen's input refused the connection."));
          return;
        }
        read(types, (offered) => {
          if (!offered.includes(SECURITY_NONE)) {
            fail(new Error("The screen's input wants a password."));
            return;
          }
          socket.write(Buffer.from([SECURITY_NONE]));
          read(4, (result) => {
            if (result.readUInt32BE(0) !== 0) {
              fail(new Error("The screen's input refused the connection."));
              return;
            }
            socket.write(Buffer.from([1]));
            read(24, (init) => {
              const width = init.readUInt16BE(0);
              const height = init.readUInt16BE(2);
              read(init.readUInt32BE(20), () => {
                settled = true;
                clearTimeout(timer);
                socket.removeAllListeners("close");
                socket.on("error", () => undefined);
                resolve({
                  width,
                  height,
                  pointer: (mask, x, y) => void socket.write(pointerEvent(mask, x, y)),
                  key: (keysym, down) => void socket.write(keyEvent(keysym, down)),
                  close: () => socket.destroy(),
                });
              });
            });
          });
        });
      });
    });
  });

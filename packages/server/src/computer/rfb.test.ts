import { mkdtempSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import { keysymsOfChord, keysymsOfText } from "./keys.ts";
import { connectRfbInput } from "./rfb.ts";

const serve = (security: number[]) => {
  const socketPath = path.join(mkdtempSync(path.join(tmpdir(), "rfb-")), "s");
  const received: Buffer[] = [];
  const server = net.createServer((socket) => {
    let step = 0;
    socket.write("RFB 003.008\n");
    socket.on("data", (chunk) => {
      step += 1;
      if (step === 1) socket.write(Buffer.from([security.length, ...security]));
      else if (step === 2) socket.write(Buffer.from([0, 0, 0, 0]));
      else if (step === 3) {
        const init = Buffer.alloc(24);
        init.writeUInt16BE(1280, 0);
        init.writeUInt16BE(800, 2);
        init.writeUInt32BE(4, 20);
        socket.write(Buffer.concat([init, Buffer.from("fake")]));
      } else received.push(Buffer.from(chunk));
    });
  });
  return new Promise<{ socketPath: string; received: Buffer[]; close: () => void }>((resolve) =>
    server.listen(socketPath, () => resolve({ socketPath, received, close: () => server.close() })),
  );
};

describe("the screen's input client", () => {
  it("shakes hands without a password and sends pointer and key events", async () => {
    const fake = await serve([1]);
    const input = await connectRfbInput(fake.socketPath);
    expect([input.width, input.height]).toEqual([1280, 800]);
    input.pointer(1, 300, 200);
    input.key(0xff0d, true);
    await vi.waitFor(() =>
      expect(Buffer.concat(fake.received).toString("hex")).toBe("0501012c00c8040100000000ff0d"),
    );
    input.close();
    fake.close();
  });

  it("refuses a server that wants a password", async () => {
    const fake = await serve([2]);
    await expect(connectRfbInput(fake.socketPath)).rejects.toThrow("password");
    fake.close();
  });
});

describe("keys", () => {
  it("names chords modifiers first and refuses what names no key", () => {
    expect(keysymsOfChord("ctrl+shift+t")).toEqual([0xffe3, 0xffe1, 0x74]);
    expect(keysymsOfChord("Return")).toEqual([0xff0d]);
    expect(keysymsOfChord("F5")).toEqual([0xffc2]);
    expect(keysymsOfChord("ctrl++")).toEqual([0xffe3, 0x2b]);
    expect(keysymsOfChord("a+b")).toBeUndefined();
    expect(keysymsOfChord("hyper+x")).toBeUndefined();
    expect(keysymsOfText("é\n€")).toEqual([0xe9, 0xff0d, 0x010020ac]);
  });
});

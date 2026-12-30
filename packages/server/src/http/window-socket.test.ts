import { WebSocket, WebSocketServer } from "@effect/platform-node/NodeWS";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ClosedWindow, frameKind, windowSocket } from "./window-socket.ts";

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const end of cleanup.splice(0)) end();
});

const PING = '{"_tag":"Ping"}';
const PONG = '{"_tag":"Pong"}';

/** The two ends of a real socket, compressed as the server's are, and what was logged. */
const opened = async () => {
  const closed: ClosedWindow[] = [];
  let now = 1_000;
  const server = new WebSocketServer({
    port: 0,
    perMessageDeflate: { threshold: 1024, zlibDeflateOptions: { level: 3 } },
    WebSocket: windowSocket(
      (window) => closed.push(window),
      () => now,
    ),
  });
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  const joined = new Promise<WebSocket>((done) => server.once("connection", done));
  const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
  const heard: string[] = [];
  client.on("message", (data) => heard.push(String(data)));
  cleanup.push(() => {
    client.terminate();
    server.close();
  });
  await once(client, "open");
  const ours = await joined;
  return {
    server: ours,
    client,
    heard,
    closed,
    pass: (ms: number) => (now += ms),
    next: () => once(client, "message"),
    /** The window's ping, as its page sends one, and its browser's answer to the server's. */
    answered: async () => {
      const answer = once(ours, "pong");
      client.send(PING);
      await answer;
    },
    gone: async () => {
      const over = once(ours, "close");
      client.terminate();
      await over;
    },
  };
};

const chunk = (type: string, text: string) =>
  JSON.stringify({ _tag: "Chunk", requestId: "7", values: [{ type, text }] });

describe("a sign of life", () => {
  it.each([PONG, PING, `${PONG}\n`, `${PING}\n`])(
    "passes a long frame still being compressed: %j",
    async (sign) => {
      const { server, heard, next } = await opened();
      const long = chunk("messages", randomBytes(3_000_000).toString("base64"));
      const first = next();
      server.send(long);
      server.send(sign);
      await first;
      expect(heard).toEqual([sign]);
      await next();
      expect(heard).toEqual([sign, long]);
    },
  );

  it("is never sent once the socket is closing", async () => {
    const { server, client } = await opened();
    const over = once(client, "close");
    server.close(1000);
    const written = vi.spyOn(Socket.prototype, "write");
    cleanup.push(() => written.mockRestore());
    server.send(PONG);
    expect(written).not.toHaveBeenCalled();
    await over;
  });
});

it("sends every other frame as it was sent before, and in order", async () => {
  const { server, heard, next } = await opened();
  const sent = vi.spyOn(WebSocket.prototype, "send");
  cleanup.push(() => sent.mockRestore());
  const frames = [chunk("message", "short"), chunk("messages", "x".repeat(500_000)), "last"];
  for (const frame of frames) server.send(frame);
  expect(sent.mock.calls).toEqual(frames.map((frame) => [frame]));
  while (heard.length < frames.length) await next();
  expect(heard).toEqual(frames);
});

describe("a window's connection, as it closes", () => {
  it("tells what its browser is known to have had, whatever the page did with it", async () => {
    const { server, closed, pass, answered, gone } = await opened();
    server.send(chunk("messages", "x".repeat(9_000)));
    pass(20_000);
    await answered();
    pass(3_000);
    await gone();
    expect(closed).toEqual([
      {
        code: 1006,
        openMs: 23_000,
        heardMs: 3_000,
        longestUnheardMs: 20_000,
        answeredMs: 3_000,
        unansweredBytes: 0,
        largestUnansweredBytes: 0,
        largestUnansweredKind: "none",
        unsentBytes: 0,
      },
    ]);
  });

  it("names the largest frame its browser hasn't answered for, though all of it was sent", async () => {
    const { server, client, closed, pass, answered, gone } = await opened();
    server.send(chunk("threads.snapshot", "x".repeat(90_000)));
    await answered();
    // The browser gets nothing more: what is sent now fits in the system's own buffers.
    client.pause();
    const small = chunk("message", "x".repeat(100));
    const large = chunk("messages", "x".repeat(50_000));
    const after = chunk("thread.upsert", "x".repeat(2_000));
    for (const frame of [small, large, after]) server.send(frame);
    pass(20_000);
    const heard = once(server, "message");
    client.send(PING);
    await heard;
    await vi.waitFor(() => expect(server.bufferedAmount).toBe(0), { timeout: 30_000 });
    pass(2_000);
    await gone();
    expect(closed).toEqual([
      {
        code: 1006,
        openMs: 22_000,
        heardMs: 2_000,
        longestUnheardMs: 20_000,
        answeredMs: 22_000,
        unansweredBytes: small.length + large.length + after.length,
        largestUnansweredBytes: large.length,
        largestUnansweredKind: "Chunk messages",
        unsentBytes: 0,
      },
    ]);
  });

  it("says what never left the server", async () => {
    const { server, client, closed, answered, gone } = await opened();
    await answered();
    client.pause();
    server.send(chunk("messages", randomBytes(12_000_000).toString("base64")));
    await vi.waitFor(() => expect(server.bufferedAmount).toBeGreaterThan(1_000_000), {
      timeout: 30_000,
    });
    await gone();
    expect(closed[0]?.unsentBytes).toBeGreaterThan(1_000_000);
  });

  it("dates an answer by its question, so one read late after a standstill doesn't look fresh", async () => {
    const { server, client, closed, pass, gone } = await opened();
    const before = chunk("message", "short");
    server.send(before);
    pass(5_000);
    client.pause();
    const heard = once(server, "message");
    client.send(PING);
    await heard;
    server.send(chunk("message", "sent after the question"));
    pass(21_000);
    const answer = once(server, "pong");
    client.resume();
    await answer;
    await gone();
    expect(closed[0]).toMatchObject({
      heardMs: 21_000,
      longestUnheardMs: 21_000,
      answeredMs: 21_000,
      unansweredBytes: chunk("message", "sent after the question").length,
    });
  });

  it("tells of a standstill that ended just before, though the window is heard again", async () => {
    const { closed, pass, answered, gone } = await opened();
    await answered();
    pass(22_000);
    await answered();
    pass(40);
    await gone();
    expect(closed[0]).toMatchObject({ heardMs: 40, longestUnheardMs: 22_000 });
  });

  it("asks no more of a window that answers nothing, and asks again once it does", async () => {
    const { server, client, answered } = await opened();
    client.pause();
    const ping = vi.spyOn(server, "ping");
    const all = new Promise<void>((done) => {
      server.on("message", (data) => {
        if (String(data) === "last") done();
      });
    });
    for (let i = 0; i < 100; i += 1) client.send(PING);
    client.send("last");
    await all;
    expect(ping).toHaveBeenCalledTimes(32);
    const caughtUp = new Promise<void>((done) => {
      server.on("pong", (id) => {
        if (String(id) === "32") done();
      });
    });
    client.resume();
    await caughtUp;
    await answered();
    expect(ping).toHaveBeenCalledTimes(33);
  });

  it("takes no answer to what was never asked", async () => {
    const { server, client, closed, pass, gone } = await opened();
    const frame = chunk("message", "short");
    server.send(frame);
    const heard = once(server, "message");
    client.pause();
    client.send(PING);
    await heard;
    pass(5_000);
    for (const made of ["", "words", "-1", "999999"]) {
      const came = once(server, "pong");
      client.pong(made);
      await came;
    }
    await gone();
    expect(closed[0]).toMatchObject({ answeredMs: 5_000, unansweredBytes: frame.length });
  });

  it("asks and logs nothing of a machine's connection, whose lines end", async () => {
    const { server, client, closed, gone } = await opened();
    const ping = vi.spyOn(server, "ping");
    for (const line of [`${PING}\n`, `${PONG}\n`, PONG, chunk("x", "y")]) {
      const heard = once(server, "message");
      client.send(line);
      await heard;
    }
    await gone();
    expect(ping).not.toHaveBeenCalled();
    expect(closed).toEqual([]);
  });
});

it("names a frame's kind by what it starts with, and never by what it holds", () => {
  expect(frameKind(chunk("threads.snapshot", "words"))).toBe("Chunk threads.snapshot");
  expect(frameKind('{"_tag":"Exit","requestId":"3","exit":{"_tag":"Success"}}')).toBe("Exit");
  expect(frameKind('{"_tag":"Chunk","requestId":"3","values":["words of theirs"]}')).toBe("Chunk");
  expect(frameKind('{"_tag":"Chunk","requestId":"3","values":[{"type":"words of theirs"}]}')).toBe(
    "Chunk",
  );
  expect(frameKind("words of theirs")).toBe("other");
  expect(frameKind(Buffer.from("words"))).toBe("bytes");
});

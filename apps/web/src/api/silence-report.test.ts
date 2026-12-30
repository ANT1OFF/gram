import { AFTER_SILENCE, silenceFrom } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Socket from "effect/socket/Socket";
import { afterEach, expect, it, vi } from "vitest";

import { silenceReport } from "./silence-report";

class FakeWebSocket extends EventTarget {
  bufferedAmount = 0;
}
afterEach(() => vi.unstubAllGlobals());

const reported = async () => {
  vi.stubGlobal("WebSocket", FakeWebSocket);
  let now = 1_000;
  const report = silenceReport("wss://gram.example/ws?opened=1", () => now);
  const dial = await Effect.runPromise(
    Socket.WebSocketConstructor.pipe(Effect.provide(report.sockets)),
  );
  const read = (socket: FakeWebSocket) => {
    socket.dispatchEvent(new Event("message"));
    return Effect.runPromise(
      Effect.scoped(Effect.flatMap(counting.reader, ({ pull }) => pull)) as Effect.Effect<unknown>,
    );
  };
  const counting = report.counting({
    reader: Effect.succeed({ pull: Effect.succeed(["frame"]) }),
  } as unknown as Socket.Socket);
  const open = () => {
    const socket = dial(report.address()) as unknown as FakeWebSocket;
    socket.dispatchEvent(new Event("open"));
    return socket;
  };
  const said = () => {
    const url = new URL(report.address());
    expect(url.searchParams.get("opened")).toBe("1");
    return silenceFrom(url.searchParams.get(AFTER_SILENCE));
  };
  return { report, dial, open, read, said, pass: (ms: number) => (now += ms) };
};

it("tells frames the browser was given and nobody counted from none that came", async () => {
  const { report, open, read, said, pass } = await reported();
  const socket = open();
  pass(5_000);
  await read(socket);
  pass(18_000);
  socket.dispatchEvent(new Event("message"));
  pass(3_000);
  socket.bufferedAmount = 14;
  report.dropped();
  expect(said()).toEqual({
    deliveredMs: 3_000,
    countedMs: 21_000,
    unsentBytes: 14,
    openMs: 26_000,
  });
});

it("says it of the socket dropped, whatever an older one still hears", async () => {
  const { report, open, said, pass } = await reported();
  const old = open();
  pass(1_000);
  open();
  pass(20_000);
  old.dispatchEvent(new Event("message"));
  report.dropped();
  expect(said()).toMatchObject({ deliveredMs: 20_000, openMs: 20_000 });
});

it("goes on saying it until a socket opens, and then no more", async () => {
  const { report, dial, open, said, pass } = await reported();
  open();
  pass(20_000);
  report.dropped();
  // Dials that never open, as on a link that is still dead.
  dial(report.address());
  dial(report.address());
  expect(said()).toMatchObject({ deliveredMs: 20_000 });
  open();
  expect(report.address()).toBe("wss://gram.example/ws?opened=1");
});

it("reads four numbers and nothing else", () => {
  for (const other of [null, "", "1", "1-2-3", "1-2-3-4-5", "1-2-3-words", "1-2-3-4000000000"])
    expect(silenceFrom(other)).toBeUndefined();
});

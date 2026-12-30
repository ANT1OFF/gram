import { AFTER_SILENCE, silenceFrom } from "@gram/contracts";
import { afterEach, expect, it, vi } from "vitest";

import type { ConnectionControl } from "./connection";
import { createRpcApi } from "./rpc";

/** A browser's socket that opens only while the link is up, and never hears a thing. */
class SilentSocket extends EventTarget {
  static readonly dialled: string[] = [];
  static readonly sockets: SilentSocket[] = [];
  static up = true;
  readyState = 0;
  bufferedAmount = 0;

  constructor(url: string) {
    super();
    SilentSocket.dialled.push(url);
    SilentSocket.sockets.push(this);
    setTimeout(() => {
      if (!SilentSocket.up) {
        this.close();
        return;
      }
      this.readyState = 1;
      this.dispatchEvent(new Event("open"));
    }, 1);
  }
  send() {}
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
}

afterEach(() => {
  SilentSocket.dialled.length = 0;
  SilentSocket.sockets.length = 0;
  SilentSocket.up = true;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("says in its next dials why it dropped a silent socket, until one of them opens", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", SilentSocket);
  vi.stubGlobal("fetch", async () => new Response(null, { status: 200 }));
  const url = "wss://gram.example/ws";
  await createRpcApi(url);
  const { dialled, sockets } = SilentSocket;
  await vi.advanceTimersByTimeAsync(4_000);
  sockets[0]?.dispatchEvent(new MessageEvent("message", { data: '{"_tag":"Pong"}' }));
  await vi.advanceTimersByTimeAsync(11_000);
  expect(dialled).toEqual([url]);
  SilentSocket.up = false;
  await vi.advanceTimersByTimeAsync(20_000);
  expect(dialled.length).toBeGreaterThan(3);
  const said = dialled
    .slice(1)
    .map((each) => silenceFrom(new URL(each).searchParams.get(AFTER_SILENCE)));
  const { openMs = 0, countedMs = 0, deliveredMs = 0 } = said[0] ?? {};
  expect(countedMs).toBeGreaterThan(20_000);
  expect(openMs - countedMs).toBeGreaterThan(3_000);
  expect(openMs - deliveredMs).toBeGreaterThan(3_000);
  for (const each of said) expect(each).toEqual(said[0]);
  // One opens, and is closed by the other side before it fell silent: nothing more to say.
  SilentSocket.up = true;
  await vi.advanceTimersByTimeAsync(6_000);
  const opened = dialled.length;
  sockets.at(-1)?.close();
  await vi.advanceTimersByTimeAsync(6_000);
  expect(dialled.slice(opened)).toEqual([url]);
});

it("waits longer for an older server's one long frame, but not for ever", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", SilentSocket);
  vi.stubGlobal("fetch", async () => new Response(null, { status: 200 }));
  const { connection } = await createRpcApi("wss://gram.example/ws");
  await vi.advanceTimersByTimeAsync(10);
  // The monitor the page reads is the one its transport reports through.
  (connection as ConnectionControl).awaitsLongFrame(true);
  await vi.advanceTimersByTimeAsync(110_000);
  expect(SilentSocket.dialled).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(25_000);
  expect(SilentSocket.dialled.length).toBeGreaterThan(1);
});

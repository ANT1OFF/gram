// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";

import { resetOutgoing } from "@/composer/outgoing-kit";
import { useOutgoingStore } from "@/stores/outgoing";
import { OUTGOING_KEY } from "@/stores/outgoing-key";

import { createRpcApi } from "./rpc";

/** A socket that never opens, so nothing redials once the test is over. */
class SilentSocket extends EventTarget {
  readonly readyState = 0;
  close() {}
  send() {}
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetOutgoing();
  sessionStorage.clear();
});

it("goes on with what a reload cut off, whatever page it opens on", async () => {
  const cutOff = {
    id: "cut-off",
    base: "/",
    threadId: "t-deps",
    input: { text: "Never left" },
    typed: "Never left",
    how: "send",
    place: "conversation",
    at: Date.now(),
    state: "sending",
  };
  sessionStorage.setItem(OUTGOING_KEY, JSON.stringify({ state: { all: [cutOff] }, version: 1 }));
  await useOutgoingStore.persist.rehydrate();
  vi.stubGlobal("WebSocket", SilentSocket);
  const api = await createRpcApi("ws://127.0.0.1:1/ws");
  await vi.waitFor(() =>
    expect(useOutgoingStore.getState().all).toMatchObject([
      { typed: "Never left", state: "failed" },
    ]),
  );
  api.close?.();
});

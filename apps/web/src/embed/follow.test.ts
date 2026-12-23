import type { GramUIMessage } from "@gram/contracts";
import { expect, it, vi } from "vitest";

import type { ApiThreadFeedEvent } from "@/api/types";

import type { FollowedMessage } from "./contract";
import { followThrough, turnIn } from "./follow";

const message = (id: string, role: "user" | "assistant", text: string): GramUIMessage => ({
  id,
  role,
  parts: [{ type: "text", text }],
  metadata: { createdAt: 0 },
});

it("tells of the turn as it grows, and of nothing once it is ended", async () => {
  vi.stubGlobal("requestAnimationFrame", (draw: () => void) => {
    queueMicrotask(draw);
    return 0;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const feed = new TransformStream<ApiThreadFeedEvent, ApiThreadFeedEvent>(
    {},
    { highWaterMark: 10 },
  );
  const writer = feed.writable.getWriter();
  const push = (event: object) => void writer.write(event as ApiThreadFeedEvent);
  const turns: (readonly FollowedMessage[])[] = [];
  const ended = new AbortController();
  const threadFeed = vi.fn(() => feed.readable.values());
  const api = { threadFeed, threadHistory: vi.fn() };
  const done = followThrough(api, "thr_1", ended.signal, (turn) => turns.push(turn));

  const chunk = (part: object) => push({ type: "chunk", messageId: "a1", chunk: part });
  push({ type: "messages", messages: [message("u1", "user", "Hello")] });
  push({ type: "caughtUp", rev: 0 });
  await vi.waitFor(() => expect(turns.at(-1)).toMatchObject([{ id: "u1" }]));
  chunk({ type: "start", messageId: "a1" });
  chunk({ type: "text-start", id: "t" });
  chunk({ type: "text-delta", id: "t", delta: "Good " });
  await vi.waitFor(() =>
    expect(turns.at(-1)).toMatchObject([{ id: "u1" }, { id: "a1", parts: [{ text: "Good " }] }]),
  );
  chunk({ type: "text-delta", id: "t", delta: "morning" });
  await vi.waitFor(() =>
    expect(turns.at(-1)?.[1]).toMatchObject({ parts: [{ text: "Good morning" }] }),
  );

  expect(turns.at(-1)?.[0]).toBe(turns.at(-2)?.[0]);
  const told = turns.length;
  ended.abort();
  chunk({ type: "text-delta", id: "t", delta: "!" });
  await writer.close();
  await done;
  expect(turns).toHaveLength(told);
});

it("follows nothing for what is no thread's id", async () => {
  const threadFeed = vi.fn();
  await followThrough({ threadFeed, threadHistory: vi.fn() }, "", AbortSignal.abort(), () => {});
  expect(threadFeed).not.toHaveBeenCalled();
});

it("begins at the message that started the turn, not at one sent into it", () => {
  const into = message("u2", "user", "Shorter");
  const steer = { ...into, metadata: { ...into.metadata, delivery: "steer" as const } };
  const nested = message("a9", "assistant", "Looking");
  const sub = { ...nested, metadata: { ...nested.metadata, parentToolUseId: "call_1" } };
  const all = [
    message("u0", "user", "Hello"),
    message("a0", "assistant", "Hi"),
    message("u1", "user", "Write it"),
    message("a1", "assistant", "Once"),
    sub,
    steer,
    message("a2", "assistant", "Short"),
  ];
  expect(turnIn(all).map(({ id }) => id)).toEqual(["u1", "a1", "u2", "a2"]);
  expect(turnIn(all.slice(1, 2)).map(({ id }) => id)).toEqual(["a0"]);
});

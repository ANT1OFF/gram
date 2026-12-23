// @vitest-environment happy-dom
import type { GramUIMessage, ThreadId } from "@gram/contracts";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ApiProvider } from "@/api/context";
import type { Api, ApiThreadFeedEvent } from "@/api/types";

import { replyIn, useShellReply } from "./shell-reply";

const message = (
  id: string,
  role: "user" | "assistant",
  text: string,
  parentToolUseId?: string,
): GramUIMessage => ({
  id,
  role,
  parts: [{ type: "text", text }],
  metadata: { createdAt: 0, ...(parentToolUseId !== undefined && { parentToolUseId }) },
});

function Page({ thread }: { thread?: string }) {
  const { prompt, messages } = useShellReply(thread);
  const words = messages.flatMap(({ parts }) =>
    parts.map((part) => ("text" in part ? part.text : "")),
  );
  return <p>{`${prompt?.id ?? "none"}: ${words.join("")}`}</p>;
}

describe("the reply to a thread's last prompt", () => {
  it("is what came after it, without a subagent's messages", () => {
    const reply = replyIn([
      message("u1", "user", "First"),
      message("a1", "assistant", "Answered"),
      message("u2", "user", "Second"),
      message("a2", "assistant", "On it"),
      message("s1", "assistant", "A subagent's", "call_1"),
      message("a3", "assistant", "Done"),
    ]);
    expect(reply.prompt?.id).toBe("u2");
    expect(reply.messages.map(({ id }) => id)).toEqual(["a2", "a3"]);
    expect(replyIn([])).toEqual({ messages: [] });
  });

  it("grows as the agent writes, and reads nothing without a thread", async () => {
    const feed = new TransformStream<ApiThreadFeedEvent, ApiThreadFeedEvent>(
      {},
      { highWaterMark: 10 },
    );
    const writer = feed.writable.getWriter();
    const push = (event: ApiThreadFeedEvent) => void writer.write(event);
    push({ type: "messages", messages: [message("u1", "user", "Hello")] });
    push({ type: "caughtUp", rev: 0 });
    const threadFeed = vi.fn((_threadId: ThreadId, _signal: AbortSignal) => feed.readable.values());
    const api = { threadFeed } as unknown as Api;
    const page = (thread?: string) => (
      <ApiProvider api={api}>
        <Page {...(thread !== undefined && { thread })} />
      </ApiProvider>
    );
    const view = render(page());
    expect(screen.getByText("none:")).toBeTruthy();
    expect(threadFeed).not.toHaveBeenCalled();

    view.rerender(page("shell-reply"));
    expect(await screen.findByText("u1:")).toBeTruthy();
    const chunk = (part: object) =>
      push({ type: "chunk", messageId: "a1", chunk: part } as unknown as ApiThreadFeedEvent);
    chunk({ type: "start", messageId: "a1" });
    chunk({ type: "text-start", id: "t" });
    chunk({ type: "text-delta", id: "t", delta: "Good " });
    expect(await screen.findByText("u1: Good")).toBeTruthy();
    chunk({ type: "text-delta", id: "t", delta: "morning" });
    expect(await screen.findByText("u1: Good morning")).toBeTruthy();
  });
});

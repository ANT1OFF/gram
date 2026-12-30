// @vitest-environment happy-dom
import { ThreadId } from "@gram/contracts/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { lazyPart } from "@/lib/lazy-part";
import type { ThreadView } from "@/thread/thread-view";

import { ChatScreen, ChatScreenSource } from "./chat-screen";

afterEach(cleanup);

const threadId = ThreadId.make("t-1");
const chat = {
  ThreadView: (({ beside }: { beside?: { placeholder?: string } }) => (
    <p>Chat: {beside?.placeholder}</p>
  )) as unknown as typeof ThreadView,
};
const draw = (load: () => Promise<typeof chat>) => {
  const source = lazyPart(load);
  const show = () =>
    render(
      <ChatScreenSource value={source}>
        <p>The page</p>
        <ChatScreen threadId={threadId} placeholder="Reply…" />
      </ChatScreenSource>,
    );
  return { source, show };
};

describe("ChatScreen", () => {
  it("draws the chat in its first render once the code is here", async () => {
    const { source, show } = draw(async () => chat);
    await source.preload();
    show();
    expect(screen.getByText("Chat: Reply…")).toBeTruthy();
  });

  it("says when the code didn't load, keeps the page, and loads on Try again", async () => {
    const load = vi.fn<() => Promise<typeof chat>>().mockRejectedValueOnce(new Error("gone"));
    load.mockResolvedValue(chat);
    draw(load).show();
    expect(await screen.findByText("Gram couldn't load this chat.")).toBeTruthy();
    expect(screen.getByText("The page")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Chat: Reply…")).toBeTruthy();
    expect(screen.queryByTestId("chat-screen-unloaded")).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
  });
});

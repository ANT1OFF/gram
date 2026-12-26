import type { ThreadId } from "@gram/contracts";
import { createContext, useContext } from "react";

import { loadMarkdown } from "@/components/ai-elements/markdown-loader";
import { LoadedPart } from "@/components/loaded-part";
import { lazyPart, type LazyPart } from "@/lib/lazy-part";
import type { ThreadView } from "@/thread/thread-view";

const chatScreen = lazyPart(() => import("@/thread/thread-view"));

/** Where the chat screen's code comes from: `thread-view.tsx`, apart from the first page's. */
export const ChatScreenSource =
  createContext<LazyPart<{ readonly ThreadView: typeof ThreadView }>>(chatScreen);

/**
 * Fetches the chat screen's code ahead of the first chat, and the markdown its messages are drawn
 * with: one without the other, across an update, is a chat of plain text. A failure is left for
 * that chat.
 */
export const preloadChatScreen = (): void => {
  chatScreen.preload().catch(() => {});
  loadMarkdown().catch(() => {});
};

/** A thread in a page of the embedding app's, drawn at once when the chat screen's code is here. */
export function ChatScreen({
  threadId,
  placeholder,
}: {
  threadId: ThreadId;
  placeholder?: string | undefined;
}) {
  return (
    <LoadedPart
      part={useContext(ChatScreenSource)}
      unloaded="Gram couldn't load this chat."
      testId="chat-screen-unloaded"
    >
      {({ ThreadView: Chat }) => (
        <Chat
          threadId={threadId}
          focused
          beside={{ header: null, ...(placeholder === undefined ? {} : { placeholder }) }}
        />
      )}
    </LoadedPart>
  );
}

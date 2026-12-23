import { ThreadId, type GramUIMessage } from "@gram/contracts";
import * as Schema from "effect/Schema";
import { useMemo } from "react";

import { useThreadFeed } from "@/stores/feeds";

import type { ShellReply, UseShellReply } from "./contract";

const isThreadId = Schema.is(ThreadId);

/** What answered the last prompt of a conversation, its subagents' messages left out. */
export function replyIn(messages: readonly GramUIMessage[]): ShellReply {
  const at = messages.findLastIndex(({ role }) => role === "user");
  const prompt = messages[at];
  return {
    ...(prompt !== undefined && { prompt }),
    messages: messages
      .slice(at + 1)
      .filter(
        ({ role, metadata }) => role === "assistant" && metadata?.parentToolUseId === undefined,
      ),
  };
}

/** The reply a thread is writing, for a page of the embedding app's that draws it itself. */
export const useShellReply: UseShellReply = (threadId) => {
  const messages = useThreadFeed(
    threadId !== undefined && isThreadId(threadId) ? threadId : undefined,
    (state) => state.messages,
  );
  return useMemo(() => replyIn(messages), [messages]);
};

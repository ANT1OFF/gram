import { ThreadId } from "@gram/contracts";

import { SideChatPanel } from "@/side-chat/side-chat-panel";

import type { ThreadSideChatProps } from "./contract";
import { ThreadConnection } from "./thread-connection";

/** A thread's side chat on a page that hasn't mounted the app, on a connection of its own. */
export function ThreadSideChat({ threadId, server, ...page }: ThreadSideChatProps) {
  return (
    <ThreadConnection
      threadId={threadId}
      server={server}
      opening="Opening the side chat…"
      meanwhile={page.meanwhile}
    >
      <SideChatPanel threadId={ThreadId.make(threadId)} page={page} />
    </ThreadConnection>
  );
}

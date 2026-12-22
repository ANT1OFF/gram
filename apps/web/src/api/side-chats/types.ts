import type { SideChatEvent, ThreadId } from "@gram/contracts";

/** `sideChat.*`: questions beside a thread, answered while its agent works. */
export interface SideChatsApi {
  /** The side chat as it stands, then each change to it; resubscribed after a drop. */
  sideChatFeed(threadId: ThreadId, signal: AbortSignal): AsyncIterable<SideChatEvent>;
  /** Asks a question, about the passage `about` when given. Resolves once it is taken. */
  askSideChat(
    threadId: ThreadId,
    question: { readonly text: string; readonly about?: string | undefined },
  ): Promise<void>;
  /** Stops the answer under way, keeping what it said. */
  stopSideChat(threadId: ThreadId): Promise<void>;
  /** Forgets the side chat. */
  clearSideChat(threadId: ThreadId): Promise<void>;
}

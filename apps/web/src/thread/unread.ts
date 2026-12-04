import type { GramUIMessage, ThreadId } from "@gram/contracts";
import { useState } from "react";

const ownWords = (message: GramUIMessage) =>
  message.role === "user" && !message.parts.some((part) => part.type === "data-thread-origin");

/**
 * The id of the first message after `since` that the user didn't write, when something before it
 * was seen: with nothing seen yet, or nothing new, there is no line to draw.
 */
export function firstUnseen(
  messages: readonly GramUIMessage[],
  since: number | undefined,
): string | undefined {
  if (since === undefined) return undefined;
  const index = messages.findIndex(
    (message) => (message.metadata?.createdAt ?? 0) > since && !ownWords(message),
  );
  return index > 0 ? messages[index]!.id : undefined;
}

/**
 * `firstUnseen` for `threadId`, taken the first render its messages are in, and again only for
 * another thread or when the person comes back after being away (`returns` changes).
 */
export function useUnseenFrom(
  threadId: ThreadId,
  messages: readonly GramUIMessage[],
  since: number | undefined,
  loaded: boolean,
  returns = 0,
): string | undefined {
  const [decided, setDecided] = useState<{
    threadId: ThreadId;
    returns: number;
    id: string | undefined;
  }>();
  const current = decided?.threadId === threadId && decided.returns === returns;
  if (loaded && !current) setDecided({ threadId, returns, id: firstUnseen(messages, since) });
  return current ? decided.id : undefined;
}

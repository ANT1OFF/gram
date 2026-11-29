import type { GramUIMessage, MessageOrigin, PendingRequest } from "@gram/contracts";
import type { JoinQueued } from "../runtime/thread-runtimes.ts";

/** How `send_message` words what it delivers: messages it joins, and why one waits. */

/** Where a user message came from, when another thread sent it. */
export const originOf = (message: GramUIMessage): MessageOrigin | undefined => {
  for (const part of message.parts) {
    if (part.type === "data-thread-origin") return part.data;
  }
  return undefined;
};

const JOINED_PREFACE =
  "These are separate messages, oldest first. A later one may change an earlier one.";

const clockTime = (ms: number) => `${new Date(ms).toISOString().slice(11, 16)} UTC`;

const messageDivider = (n: number, at: number | undefined) =>
  `── Message ${n}${at === undefined ? "" : `, sent ${clockTime(at)}`} ──`;

/**
 * A message from the same sender folded into its queued one, each marked as a message of its own
 * and in the order they were sent. The queued item's origin stays, less a `mode` the new message
 * doesn't share: the card would otherwise give the whole row the first one's reason for waiting.
 * How many it holds comes from the runtime, never from the text, which is the agent's and may look
 * like a joined item.
 */
export const joinMessages: JoinQueued = ({ input, queuedAt, messages }, next, now) => {
  const body =
    messages > 1
      ? input.text
      : `${JOINED_PREFACE}\n\n${messageDivider(1, queuedAt)}\n${input.text}`;
  const joined = {
    ...input,
    text: `${body}\n\n${messageDivider(messages + 1, now)}\n${next.text}`,
  };
  if (input.origin?.mode === undefined || input.origin.mode === next.origin?.mode) return joined;
  const { mode: _, ...origin } = input.origin;
  return { ...joined, origin };
};

export const waited = (ms: number) => {
  const minutes = Math.floor(ms / 60_000);
  return minutes < 1 ? "under a minute" : minutes === 1 ? "1 minute" : `${minutes} minutes`;
};

const CARD_WORDS: Record<PendingRequest["kind"], string> = {
  approval: "an approval",
  question: "a question",
  plan: "a plan",
};

export const cardQueuedNote = (kind: PendingRequest["kind"]): string =>
  `Its turn is held on ${CARD_WORDS[kind]} card that waits on the user, so this message reaches it only once they answer. If it can't wait, tell the user what the card holds back.`;

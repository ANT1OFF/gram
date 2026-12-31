import type { PendingRequest } from "@gram/contracts";

/** What the agent is told of an answer: its words, and that its merge was already under way. */
export const told = (message: string | undefined, inFlight: string | undefined) => {
  const parts = [message, inFlight].filter((part) => part !== undefined);
  return parts.length === 0 ? {} : { message: parts.join(" ") };
};

/** Whether two readings of a card are the very same one. */
export const sameCard = (a: PendingRequest, b: PendingRequest | undefined): boolean =>
  b !== undefined && JSON.stringify(a) === JSON.stringify(b);

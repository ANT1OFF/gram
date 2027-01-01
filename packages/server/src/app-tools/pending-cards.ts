import type { ThreadId } from "@gram/contracts";

/** A card a shared decision (`sharedCard`) waits on, by the thread that raised it. */
export interface PendingCard {
  readonly threadId: ThreadId;
}

const pendingCards = new WeakMap<object, Map<string, PendingCard>>();

/** The cards a gate is waiting on now, by their shared key: one map per gate. */
export const pendingCardsOf = (gate: object): Map<string, PendingCard> => {
  const known = pendingCards.get(gate);
  if (known !== undefined) return known;
  const made = new Map<string, PendingCard>();
  pendingCards.set(gate, made);
  return made;
};

/** What a call gets that joined its caller's own waiting card (`sharedCard`): it did nothing. */
export const askedElsewhere = (tool: string, askedIn: ThreadId) => ({
  askedElsewhere: askedIn,
  done: false,
  note: `The user is already being asked this same ${tool} call from this thread. That card is the one decision; this call did nothing, raised no card and needn't be repeated.`,
});

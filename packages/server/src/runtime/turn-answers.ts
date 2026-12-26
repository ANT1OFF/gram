import type { TurnId } from "@gram/contracts";
import * as Context from "effect/Context";

const TURNS_MOST = 1_000;

/**
 * Who else's words a turn took in, by the turn, which no message of the thread shows as theirs: who
 * answered its cards, and who changed the Waiting on you items that a message's note or
 * `list_waits` tells of.
 * `undefined` among them is nobody known.
 */
export const makeTurnAnswers = () => {
  const turns = new Map<TurnId, Set<string | undefined>>();
  return {
    /** Said before the words reach the agent. */
    note: (turnId: TurnId, person: string | undefined): void => {
      const people = turns.get(turnId) ?? new Set();
      people.add(person);
      turns.delete(turnId);
      turns.set(turnId, people);
      for (const oldest of turns.keys()) {
        if (turns.size <= TURNS_MOST) break;
        turns.delete(oldest);
      }
    },
    of: (turnId: TurnId): ReadonlySet<string | undefined> => turns.get(turnId) ?? new Set(),
  };
};

/** The one record the runtimes write and the lent devices' turns read. */
export const TurnAnswers = Context.Reference("@gram/server/TurnAnswers", {
  defaultValue: makeTurnAnswers,
});

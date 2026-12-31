import type { SinkAck } from "@gram/contracts/server";

export interface DescriptionsTaken {
  /**
   * Tells `listener` whether the receiver says it takes `workspace.described` (`SinkAck.takes`):
   * now, and each time that changes. Not before it has answered once. The answer stops listening.
   */
  onDescriptionsTaken(listener: (taken: boolean) => void): () => void;
}

/** Whether a receiver takes descriptions, by the last answer it gave (`answered`). */
export const makeDescriptionsTaken = (): DescriptionsTaken & {
  readonly answered: (answer: SinkAck) => void;
} => {
  let taken = false;
  const listeners = new Set<(taken: boolean) => void>();
  return {
    answered: ({ takes }) => {
      const now = takes?.includes("workspace.described") === true;
      if (now === taken) return;
      taken = now;
      for (const listener of listeners) listener(now);
    },
    onDescriptionsTaken: (listener) => {
      listeners.add(listener);
      listener(taken);
      return () => void listeners.delete(listener);
    },
  };
};

/** For a sink with no receiver to ask. */
export const DESCRIPTIONS_TAKEN: DescriptionsTaken = {
  onDescriptionsTaken: (listener) => {
    listener(true);
    return () => undefined;
  },
};

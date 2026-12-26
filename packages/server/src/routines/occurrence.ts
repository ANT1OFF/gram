import type { RoutineClaim, ThreadId } from "@gram/contracts";

/** Where an occurrence stands. */
export type Phase =
  | { readonly phase: "pending" }
  | { readonly phase: "held"; readonly heldId: string }
  | { readonly phase: "spawning"; readonly threadId: ThreadId }
  | { readonly phase: "live"; readonly threadId: ThreadId; readonly title: string }
  | { readonly phase: "settled"; readonly threadId?: ThreadId };

/** The durable facts an occurrence's phase is read from, gathered by `phaseOf`. */
export interface OccurrenceFacts {
  /** The claim as kept: whether it was seen held, or seen to make a worker. */
  readonly claim: Pick<RoutineClaim, "heldId" | "threadId">;
  /** The held brief whose request id is the claim's, if one is in the outbox. */
  readonly heldId: string | undefined;
  /** The spawn of the claim's request id was begun: its thread id is in the outbox's requests. */
  readonly requested: boolean;
  /** The thread the claim's request id names: absent when no row has it. */
  readonly thread:
    | {
        readonly id: ThreadId;
        readonly title: string;
        /** Still this routine's worker in its workspace: not detached or moved. */
        readonly mine: boolean;
        /** Its spawn finished: the spawn's audit entry is there. */
        readonly spawned: boolean;
        /** Not parked, and live on the ledger (or not on it yet). */
        readonly live: boolean;
      }
    | undefined;
  /** The thread the claim's request id names was closed. */
  readonly closed: boolean;
}

/**
 * Where an occurrence stands, from its facts alone. A brief still held wins; then the thread its
 * request id names; and with neither, it is pending only while nothing durable says it got further
 * (it was seen held or making a worker, or that worker was closed), else it settled.
 */
export const occurrencePhase = (facts: OccurrenceFacts): Phase => {
  if (facts.heldId !== undefined) return { phase: "held", heldId: facts.heldId };
  const thread = facts.thread;
  if (thread === undefined) {
    const got =
      facts.claim.heldId !== undefined || facts.claim.threadId !== undefined || facts.closed;
    return got ? { phase: "settled" } : { phase: "pending" };
  }
  if (!thread.mine) return { phase: "settled" };
  if (!thread.spawned) return { phase: "spawning", threadId: thread.id };
  return thread.live
    ? { phase: "live", threadId: thread.id, title: thread.title }
    : { phase: "settled", threadId: thread.id };
};

/** Whether an occurrence that stands so still has something to finish. */
export const unsettled = (phase: Phase) =>
  phase.phase === "held" || phase.phase === "spawning" || phase.phase === "live";

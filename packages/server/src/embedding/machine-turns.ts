import {
  effectiveCheckout,
  type HostId,
  hostOf,
  type Thread,
  type ThreadSummary,
} from "@gram/contracts";

/**
 * What a hosted worker machine's provider is told of its turns with each `…/status`: whether a
 * turn of any thread on it runs now, and when none does, since when (epoch ms). A provider may put
 * off a planned move of a machine while it is not idle; one that doesn't know the field ignores it.
 */
export interface MachineTurns {
  readonly running: boolean;
  readonly idleSince?: number;
}

const IN_A_TURN: ReadonlySet<string> = new Set([
  "starting",
  "running",
  "needsApproval",
  "needsInput",
]);

interface AtWork {
  readonly status: ThreadSummary["status"];
  readonly compaction?: unknown;
  readonly activity?: unknown;
  readonly queue: ReadonlyArray<unknown>;
  readonly background?: ReadonlyArray<unknown> | undefined;
}

type Placed = Pick<Thread, "checkout" | "currentCheckout">;

/**
 * Whether a thread holds its machine at work: in a turn (waiting on a question or an approval
 * too), compacting, with subagents or background tasks running, or with a message queued for its
 * next turn. A worker between two tool calls is in its turn.
 */
export const atWork = (summary: AtWork): boolean =>
  IN_A_TURN.has(summary.status) ||
  summary.compaction !== undefined ||
  summary.activity !== undefined ||
  summary.queue.length > 0 ||
  (summary.background?.length ?? 0) > 0;

const machineOf = (thread: Placed): string => hostOf(effectiveCheckout(thread));

/**
 * The turns of each machine, from the live threads on it. A turn's end is noted as it happens
 * (`ended`), and a look that finds one at work counts as one too, so `idleSince` is the latest of
 * the two, and never before `since`, when this began to watch: a server that just started can't
 * vouch for longer.
 */
export const makeMachineTurns = (since: number) => {
  const last = new Map<string, number>();
  const mark = (machine: string, at: number) =>
    last.set(machine, Math.max(last.get(machine) ?? since, at));
  return {
    ended: (thread: Placed, at: number): void => {
      mark(machineOf(thread), at);
    },
    of: (
      machine: HostId,
      threads: ReadonlyArray<AtWork & { readonly thread: Placed }>,
      now: number,
    ): MachineTurns => {
      if (threads.some((each) => machineOf(each.thread) === machine && atWork(each))) {
        mark(machine, now);
        return { running: true };
      }
      return { running: false, idleSince: last.get(machine) ?? since };
    },
  };
};

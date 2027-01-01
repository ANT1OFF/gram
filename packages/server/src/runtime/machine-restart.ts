/** The `noticeKeys` key of the queued note a continued turn starts with. */
export const MACHINE_RESTART_KEY = "machine-restart";

/** How many times a thread's work is carried on after a machine restart within `WINDOW`. */
export const MACHINE_RESTART_CONTINUATIONS = 3;
export const MACHINE_RESTART_WINDOW_MS = 60 * 60_000;
export const recentContinuations = (recent: ReadonlyArray<number>, now: number) =>
  recent.filter((at) => now - at < MACHINE_RESTART_WINDOW_MS);

/** The note the continued turn starts with, in Gram's words: a move's when `moved`. */
export const machineRestartText = (machine: string, moved?: true): string =>
  moved === true
    ? machineMovedText(machine)
    : `Note: ${machine}, the machine this session runs on, restarted and cut your last turn short. ` +
      "This is the same conversation, resumed there. Anything that was running with it (shells, " +
      "background tasks, subagents) stopped, and a call it cut off may not have finished: check what it " +
      "left, then continue where you left off.";

/** The note a turn a machine move cut short continues with, in Gram's words. */
export const machineMovedText = (machine: string): string =>
  `Note: ${machine}, the machine this session runs on, was replaced mid-turn and came back with ` +
  "the same disk. This is the same conversation, resumed there. Tool calls that were running may " +
  "not have completed, and anything running with it (shells, background tasks, subagents) " +
  "stopped, so check the state of what you were doing before you carry on, then continue where " +
  "you left off.";

/** The note a thread goes on with when only work it had left running after its turn was cut. */
export const machineBackgroundText = (machine: string, moved?: true): string =>
  `Note: ${machine}, the machine this session runs on, ` +
  (moved === true ? "was replaced and came back with the same disk" : "restarted") +
  " after your last turn. This is the same conversation, resumed there. Work you had left " +
  "running in the background (shells, background tasks, subagents) stopped with it. If that work " +
  "was not finished, look how far it got and start it again. If you had nothing left to do, say " +
  "so in a line.";

/** What a tool call the move cut off ends with: it was stopped, how it ended is unknown. */
export const machineMovedToolText = (machine: string): string =>
  `Interrupted: ${machine} was replaced while this ran, so it stopped before it finished. Its result is unknown.`;

/** What a tool call the restart (or the move, when `moved`) cut off ends with. */
export const machineRestartToolText = (machine: string, moved?: true): string =>
  moved === true
    ? machineMovedToolText(machine)
    : `Interrupted: ${machine} restarted while this ran, so it stopped before it finished. Its result is unknown.`;

/**
 * What a session's end on a restarted machine leaves the thread to do:
 * - `continue`: open the same conversation there again and carry on the cut turn, the background
 *   work the restart stopped (`background`), or the queue;
 * - `rest`: nothing was going on, the user had stopped the turn, or the thread is archived, so it
 *   just rests;
 * - `fail`: the turn waited on the user, or the machine restarted too often, so it fails as any
 *   session that ended under a turn does, saying why.
 */
export type AfterMachineRestart = (
  | {
      readonly kind: "continue";
      readonly continued: "turn" | "queue";
      readonly background?: true;
    }
  | { readonly kind: "rest" }
  | { readonly kind: "fail"; readonly reason: string }
) & {
  readonly machine: string;
  /** The machine was replaced, not only restarted (`RestartFacts.moved`). */
  readonly moved?: true;
};

/** The transcript's marker of a continuation (`SessionRestartData.machineRestart`). */
export const restartMarkerOf = (
  restart: Extract<AfterMachineRestart, { readonly kind: "continue" }>,
): { readonly machine: string; readonly continued: "turn" | "queue"; readonly moved?: true } => ({
  machine: restart.machine,
  continued: restart.continued,
  ...(restart.moved === true ? { moved: true as const } : {}),
});

/** What the thread was doing as its session ended. */
export interface RestartFacts {
  readonly machine: string;
  /**
   * The machine was replaced (a move), not only restarted. A turn waiting on the user is continued
   * then too: the agent asks again in the resumed session, and the move isn't the user's to fix.
   */
  readonly moved?: boolean;
  /** A turn was open and the agent had its input: the restart cut it short. */
  readonly turnCut: boolean;
  /** No turn was open, and the restart stopped work left running in the background. */
  readonly backgroundCut?: boolean;
  /** A turn was open at all, its input taken or not. */
  readonly turnOpen: boolean;
  /** The user asked to stop that turn, or a pause to end it at its next tool boundary. */
  readonly stopAsked: boolean;
  /** Something is queued to go next: the user's messages, or a system delivery. */
  readonly queued: boolean;
  /** The turn waited on the user: an approval, a question or a plan. */
  readonly waitingOnUser: boolean;
  /** The thread is archived, and nobody sent it anything since (`leftArchived`). */
  readonly archived: boolean;
  /** When the thread's work was last carried on after a machine restart, epoch ms. */
  readonly recent: ReadonlyArray<number>;
  readonly now: number;
}

/**
 * Why Gram may not carry a cut turn on by itself, or `undefined` when it may: the turn waited on the
 * user (an approval, a question or a plan), or the thread was carried on
 * `MACHINE_RESTART_CONTINUATIONS` times within the window already. Every path that continues a cut
 * turn on its own (a machine restart, Gram's own restart) asks this.
 */
export const continuationHold = (facts: {
  readonly waitingOnUser: boolean;
  readonly recent: ReadonlyArray<number>;
  readonly now: number;
}): "waitsOnUser" | "budgetSpent" | undefined =>
  facts.waitingOnUser
    ? "waitsOnUser"
    : recentContinuations(facts.recent, facts.now).length >= MACHINE_RESTART_CONTINUATIONS
      ? "budgetSpent"
      : undefined;

/** The note a continued thread starts with; none when only what was queued goes on. */
export const continuationTextOf = (
  restart: Extract<AfterMachineRestart, { readonly kind: "continue" }>,
): string | undefined => {
  if (restart.background === true) return machineBackgroundText(restart.machine, restart.moved);
  return restart.continued === "turn"
    ? machineRestartText(restart.machine, restart.moved)
    : undefined;
};

/** The decision, and the continuation times to keep for the next one. */
export const afterMachineRestart = (
  facts: RestartFacts,
): { readonly next: AfterMachineRestart; readonly recent: ReadonlyArray<number> } => {
  const { now } = facts;
  const machine = {
    machine: facts.machine,
    ...(facts.moved === true ? { moved: true as const } : {}),
  };
  const recent = recentContinuations(facts.recent, now);
  const background = facts.backgroundCut === true && !(facts.waitingOnUser && facts.moved !== true);
  if (facts.archived) return { next: { kind: "rest", ...machine }, recent };
  if (facts.turnOpen && facts.stopAsked) return { next: { kind: "rest", ...machine }, recent };
  if (!facts.turnOpen && !facts.queued && !background)
    return { next: { kind: "rest", ...machine }, recent };
  const hold = continuationHold({
    waitingOnUser: facts.waitingOnUser && facts.moved !== true,
    recent,
    now,
  });
  if (hold === "waitsOnUser")
    return {
      next: {
        kind: "fail",
        ...machine,
        reason: `${facts.machine} restarted while this turn waited on you, so Gram didn't continue it. Send a message to carry on.`,
      },
      recent,
    };
  if (hold === "budgetSpent")
    return {
      next: {
        kind: "fail",
        ...machine,
        reason: `${facts.machine} ${facts.moved === true ? "was replaced" : "restarted"} again, and Gram already continued this thread ${MACHINE_RESTART_CONTINUATIONS} times in the last hour, so it waits for you this time.`,
      },
      recent,
    };
  return {
    next: {
      kind: "continue",
      ...machine,
      continued: facts.turnCut ? "turn" : "queue",
      ...(background ? { background: true as const } : {}),
    },
    recent: [...recent, now],
  };
};

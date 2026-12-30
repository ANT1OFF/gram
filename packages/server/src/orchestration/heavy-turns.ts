import type { ThreadId } from "@gram/contracts";

/**
 * Turns for heavy steps on a machine several workers share. A shared machine holds the largest
 * size any of its workers asked for, not the sum, so two heavy steps can fill what one asked for,
 * and the kernel then ends the hungriest process there, whoever's it is. So at most `slotsOf`
 * workers hold room for a heavy step at once; the rest wait in line and are told when it is
 * their turn. Kept in memory: after a restart of the server nobody waits, and a kill it then
 * sees lowers the slots again.
 */

/**
 * Heavy steps a machine runs at once, by the size it holds. On an 8 GiB machine three workers at
 * rest took 2.2 GiB and one heavy step added 1.5 to 2.7 GiB, so a second at once leaves no room
 * for a third worker's or for a larger repository's (measured 29 November 2026).
 */
export const HEAVY_SLOTS = 1;
/** At the larger size (`LARGER_SIZE`), which holds twice the memory. */
export const LARGER_SLOTS = 2;
/** The size the machine is asked for while more steps run than it holds, or to escalate. */
export const LARGER_SIZE = "xlarge";
/** How long a memory kill on the machine halves its slots, and how far back kills are counted. */
export const KILL_WINDOW_MS = 60 * 60_000;
/**
 * Kills this close after a thread's last solo kill are the same failed step (a test run's workers
 * ended one after another), not a second one.
 */
export const SAME_STEP_MS = 2 * 60_000;
/** How long a hold Gram asks for itself (a turn come, or an escalation) lasts, in minutes. */
export const GRANTED_MINUTES = 30;

/** How long a turn that came for a job waits for the job to start, in minutes. */
export const JOB_START_MINUTES = 5;
/** The longest a job holds its turn, in minutes, should its end never be seen. */
export const JOB_TURN_MINUTES = 120;

export interface HeavyHold {
  readonly thread: ThreadId;
  readonly size: string;
  /** The size this worker asked for. The machine may hold more for another worker. */
  readonly requestedSize?: string;
  /** Epoch ms it ends at. */
  readonly until: number;
  /** The job it was taken for (`start_job` with `heavy`): the hold ends when the job does. */
  readonly job?: string;
}

export interface HeavyAsk {
  readonly thread: ThreadId;
  readonly size: string;
  readonly minutes?: number | undefined;
  readonly reason?: string | undefined;
  /** Epoch ms it was asked at. */
  readonly at: number;
  /** Asked by `start_job`, which is called again once the turn comes. */
  readonly forJob?: boolean | undefined;
}

export interface MachineTurns {
  readonly holds: ReadonlyArray<HeavyHold>;
  /** In the order they asked. */
  readonly waiting: ReadonlyArray<HeavyAsk>;
  /** A memory kill here halves the slots until then. */
  readonly loweredUntil?: number;
  /** When a step was killed for memory while its thread held the machine's room alone. */
  readonly soloKills: ReadonlyArray<{ readonly thread: ThreadId; readonly at: number }>;
  /** When the machine's memory kills within the window were, epoch ms, oldest first. */
  readonly kills: ReadonlyArray<number>;
}

export const NO_TURNS: MachineTurns = { holds: [], waiting: [], soloKills: [], kills: [] };

/** What still stands at `now`: holds not yet ended, kills within the window. */
export const live = (turns: MachineTurns, now: number): MachineTurns => {
  const { loweredUntil, ...rest } = turns;
  return {
    ...rest,
    holds: turns.holds.filter((hold) => hold.until > now),
    soloKills: turns.soloKills.filter((kill) => now - kill.at < KILL_WINDOW_MS),
    kills: turns.kills.filter((at) => now - at < KILL_WINDOW_MS),
    ...(loweredUntil !== undefined && loweredUntil > now ? { loweredUntil } : {}),
  };
};

/** How many heavy steps the machine runs at once now. */
export const slotsOf = (turns: MachineTurns, now: number): number => {
  const standing = live(turns, now);
  const slots = standing.holds.some((hold) => hold.size === LARGER_SIZE)
    ? LARGER_SLOTS
    : HEAVY_SLOTS;
  return standing.loweredUntil === undefined ? slots : Math.max(1, slots / 2);
};

export type TurnVerdict =
  | { readonly kind: "admit" }
  | {
      readonly kind: "queued";
      /** 1 for the next in line. */
      readonly position: number;
      readonly holders: ReadonlyArray<HeavyHold>;
    };

/**
 * A heavy ask: admitted when the thread already holds room, or when there is a free slot and
 * nobody asked before it; otherwise it waits in line (keeping its place if it waited already).
 */
export const askTurn = (
  turns: MachineTurns,
  ask: HeavyAsk,
  now: number,
): { readonly turns: MachineTurns; readonly verdict: TurnVerdict } => {
  const standing = live(turns, now);
  if (standing.holds.some((hold) => hold.thread === ask.thread))
    return { turns: standing, verdict: { kind: "admit" } };
  const before = standing.waiting.findIndex((each) => each.thread === ask.thread);
  const ahead = before === -1 ? standing.waiting.length : before;
  if (standing.holds.length < slotsOf(standing, now) && ahead === 0)
    return {
      turns: {
        ...standing,
        waiting: standing.waiting.filter((each) => each.thread !== ask.thread),
      },
      verdict: { kind: "admit" },
    };
  const waiting =
    before === -1
      ? [...standing.waiting, ask]
      : standing.waiting.map((each, index) => (index === before ? { ...ask, at: each.at } : each));
  return {
    turns: { ...standing, waiting },
    verdict: { kind: "queued", position: ahead + 1, holders: standing.holds },
  };
};

/** The thread holds room until `until` (an admitted ask the machine answered). */
export const granted = (turns: MachineTurns, hold: HeavyHold, now: number): MachineTurns => {
  const standing = live(turns, now);
  return {
    ...standing,
    holds: [...standing.holds.filter((each) => each.thread !== hold.thread), hold],
    waiting: standing.waiting.filter((each) => each.thread !== hold.thread),
  };
};

/** The thread gave its room back, or stopped waiting for it. */
export const gaveBack = (turns: MachineTurns, thread: ThreadId, now: number): MachineTurns => {
  const standing = live(turns, now);
  return {
    ...standing,
    holds: standing.holds.filter((each) => each.thread !== thread),
    waiting: standing.waiting.filter((each) => each.thread !== thread),
  };
};

/** The asks whose turn has come: as many from the front of the line as there are free slots. */
export const dueTurns = (turns: MachineTurns, now: number): ReadonlyArray<HeavyAsk> => {
  const standing = live(turns, now);
  const free = slotsOf(standing, now) - standing.holds.length;
  return free <= 0 ? [] : standing.waiting.slice(0, free);
};

/**
 * The kernel ended a process on the machine for memory at `at`: its slots halve for the window.
 * `busy` is every thread whose command ran on the machine between samples. When that is the one thread
 * holding room and nobody else, the kill was its step's; a second such kill of the same thread
 * within the window is `escalate`: its step needs a larger size, not its turn. A kill beside
 * another thread's command, or with `busy` unknown, says nothing of whose step it was.
 */
export const memoryKilled = (
  turns: MachineTurns,
  at: number,
  busy?: ReadonlyArray<ThreadId>,
): { readonly turns: MachineTurns; readonly escalate?: ThreadId } => {
  const standing = live(turns, at);
  const lowered = {
    ...standing,
    loweredUntil: Math.max(standing.loweredUntil ?? 0, at + KILL_WINDOW_MS),
    kills: [...standing.kills, at],
  };
  const [alone, ...others] = standing.holds;
  if (alone === undefined || others.length > 0) return { turns: lowered };
  const onlyItsStep =
    busy !== undefined && busy.length > 0 && busy.every((thread) => thread === alone.thread);
  if (!onlyItsStep) return { turns: lowered };
  const before = standing.soloKills.find((kill) => kill.thread === alone.thread);
  if (before !== undefined && at - before.at < SAME_STEP_MS)
    return {
      turns: {
        ...lowered,
        soloKills: standing.soloKills.map((kill) =>
          kill.thread === alone.thread ? { ...kill, at } : kill,
        ),
      },
    };
  const again = before !== undefined;
  return {
    turns: {
      ...lowered,
      soloKills: [
        ...standing.soloKills.filter((kill) => kill.thread !== alone.thread),
        { thread: alone.thread, at },
      ],
    },
    ...(again && alone.size !== LARGER_SIZE ? { escalate: alone.thread } : {}),
  };
};

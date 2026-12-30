/**
 * How much one hosted server may ask of a lent machine. The counts per thread use ids the server
 * chooses, so they only keep one thread from crowding out another; the counts per server are the
 * ones it can't dodge. One of these is made per server the app is signed in to.
 */

/** Asks waiting for an answer, the one on screen included. */
export const ASKS_WAITING_PER_THREAD = 3;
export const ASKS_WAITING_MOST = 8;
/** Requests a server may make in `ASK_WINDOW_MS`: asks, and requests refused for their path. */
export const ASKS_PER_WINDOW = 20;
export const ASK_WINDOW_MS = 10 * 60_000;
/** This many asks in a row refused or left unanswered pause lending to the server. */
export const REFUSALS_IN_A_ROW = 3;

/** Commands of a server's that may run at once under a yes given beforehand, which no ask holds back. */
export const RUNNING_UNASKED_MOST = 8;

export type AskOutcome = "allowed" | "refused" | "unanswered" | "withdrawn" | "stopped" | "unasked";

export interface Admitted {
  readonly settle: (outcome: AskOutcome) => void;
}

export interface AskLimits {
  /**
   * Whether a request may wait for the person's answer. When it may, it is counted, and the
   * `settle` it comes with says how it ended; only its first call counts.
   */
  readonly admit: (thread: string) => Admitted | "too-many-requests" | "paused";
  /** Lets one more command run that nobody was asked about, until it is called; undefined when full. */
  readonly runUnasked: () => (() => void) | undefined;
  /**
   * Counts a request that was refused before any ask, for its path. These tell a server a little
   * about the disk each time, so they come out of the same allowance as asks.
   */
  readonly refusedUnasked: () => "ok" | "too-many-requests" | "paused";
  /** Whether lending to the server is paused. Asks already waiting must be taken down with it. */
  readonly paused: () => boolean;
  /** Pauses lending to the server, as refusals in a row do. It only takes authority away. */
  readonly pause: () => void;
  /** Lifts the pause. A decision: only a window the main process owns may call it. */
  readonly lift: () => void;
  readonly waiting: () => number;
}

export const makeAskLimits = (
  now: () => number,
  start: { readonly paused: boolean } = { paused: false },
  onPaused: () => void = () => undefined,
): AskLimits => {
  const waiting = new Map<string, number>();
  let recent: Array<number> = [];
  let inARow = 0;
  let paused = start.paused;
  const running = new Set<object>();
  const total = () => [...waiting.values()].reduce((sum, count) => sum + count, 0);
  const overRate = (): boolean => {
    const from = now() - ASK_WINDOW_MS;
    recent = recent.filter((time) => time > from);
    return recent.length >= ASKS_PER_WINDOW;
  };
  return {
    admit: (thread) => {
      if (paused) return "paused";
      if (overRate()) return "too-many-requests";
      const mine = waiting.get(thread) ?? 0;
      if (mine >= ASKS_WAITING_PER_THREAD || total() >= ASKS_WAITING_MOST)
        return "too-many-requests";
      waiting.set(thread, mine + 1);
      recent.push(now());
      let done = false;
      return {
        settle: (outcome) => {
          if (done) return;
          done = true;
          const left = (waiting.get(thread) ?? 1) - 1;
          if (left <= 0) waiting.delete(thread);
          else waiting.set(thread, left);
          if (outcome === "allowed") inARow = 0;
          else if (outcome !== "stopped" && outcome !== "unasked") {
            inARow += 1;
            if (inARow >= REFUSALS_IN_A_ROW && !paused) {
              paused = true;
              onPaused();
            }
          }
        },
      };
    },
    runUnasked: () => {
      if (running.size >= RUNNING_UNASKED_MOST) return undefined;
      const one = {};
      running.add(one);
      return () => void running.delete(one);
    },
    refusedUnasked: () => {
      if (paused) return "paused";
      if (overRate()) return "too-many-requests";
      recent.push(now());
      return "ok";
    },
    paused: () => paused,
    pause: () => {
      if (paused) return;
      paused = true;
      onPaused();
    },
    lift: () => {
      paused = false;
      inARow = 0;
    },
    waiting: total,
  };
};

import type { PrStatus } from "@gram/contracts";
import { offScreenWatchSweeps } from "../github/poll-backoff.ts";
import type { ActivityLevel } from "./activity.ts";

/**
 * How closely a thread is being looked at. `focused`: it is the focused pane of the window the user
 * is in. `shown`: a pane shows it. `listed`: only its sidebar row is on screen. `hidden`: every
 * sidebar is collapsed and no pane shows it, so none of its chips can be seen.
 */
export type Attention = "focused" | "shown" | "listed" | "hidden";

const RANK: Record<Attention, number> = { focused: 3, shown: 2, listed: 1, hidden: 0 };

/** The closest of several threads' attention: a checkout is as watched as its most-watched thread. */
export const closestAttention = (each: ReadonlyArray<Attention>): Attention =>
  each.reduce<Attention>((best, next) => (RANK[next] > RANK[best] ? next : best), "hidden");

export interface LookupCadenceInput {
  readonly attention: Attention;
  /** A monitor, review monitor or babysit is on: an agent is waiting on a notification. */
  readonly watched: boolean;
  /** Since the user last focused one of its threads, or one last saw activity. */
  readonly idleMs: number;
  /** Something just happened that GitHub is about to react to: a push, a rerun, a re-review. */
  readonly burst: boolean;
  /**
   * A PR one of its threads follows besides the branch's (bound elsewhere, followed, or its branch's
   * while bound to another) is open or not looked up yet: its merge is what the thread waits on.
   */
  readonly followsOpen?: boolean | undefined;
  /** The branch's PR as last seen, and the checkout's HEAD. */
  readonly pr?: Pick<PrStatus, "state" | "checks" | "headRefOid" | "review"> | undefined;
  readonly head?: string | undefined;
  readonly level: ActivityLevel;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const byIdle = (idleMs: number): number => {
  if (idleMs < 10 * MINUTE) return 1;
  if (idleMs < HOUR) return 2;
  if (idleMs < 6 * HOUR) return 4;
  if (idleMs < 24 * HOUR) return 12;
  return 40;
};

const CLOSED_EVERY = 20;
const WATCHED_AT_MOST = 4;

/**
 * Sweeps from one GitHub lookup of a checkout to the next: 1 is every sweep, `Infinity` never.
 *
 * A PR merged at the checkout's own HEAD is never asked about again: nothing GitHub can say about it
 * changes what the badge shows, and a commit on top moves HEAD and ends that. Unless another PR its
 * threads follow is still open (`followsOpen`), which only these lookups would see merge.
 */
export const lookupEvery = (input: LookupCadenceInput): number => {
  if (input.burst) return 1;
  const { pr, head } = input;
  const onHead = pr !== undefined && head !== undefined && head !== "" && pr.headRefOid === head;
  if (pr?.state === "MERGED" && onHead && input.followsOpen !== true) {
    return Number.POSITIVE_INFINITY;
  }
  if (input.attention === "hidden") {
    return input.watched ? offScreenWatchSweeps(input.level) : Number.POSITIVE_INFINITY;
  }
  const expecting =
    pr?.state === "OPEN" && (pr.checks === "pending" || pr.review?.roundInFlight === true);
  const idle = byIdle(input.idleMs);
  let every = input.attention === "focused" || expecting ? 1 : idle;
  if (input.attention === "shown") every = Math.min(every, 4);
  if (pr?.state === "CLOSED") every = Math.max(every, CLOSED_EVERY);
  return input.watched ? Math.min(every, WATCHED_AT_MOST) : every;
};

/**
 * What a sweep with a window showing does for one checkout. `full`: every tier. `watch`: the PR
 * lookup alone, as the hidden sweep does. `local`: nothing from the network.
 */
export type SweepTier = "full" | "watch" | "local";

/**
 * What this sweep does for a checkout that is asked about every `every` sweeps (`lookupEvery`) and
 * has been passed over `skipped` times in a row. Until it is due, nothing from the network. When it
 * is, every tier if one of its chips is on screen; the PR lookup alone if none is, which is only ever
 * a watched thread, whose agent is waiting on a notification no chip coming back would deliver.
 */
export const sweepTier = (checkout: {
  /** No chip of any of its threads is on screen. */
  readonly gated: boolean;
  /** Sweeps in a row that left its network tier alone. */
  readonly skipped: number;
  readonly every: number;
}): SweepTier => {
  if (checkout.skipped + 1 < checkout.every) return "local";
  return checkout.gated ? "watch" : "full";
};

/**
 * Sweeps between local reads of a checkout only its sidebar row shows. Its watcher reports each
 * change as it lands, so the sweep's read is the fallback for one it missed: an edit under a pruned
 * build dir, or a folder the OS wouldn't watch.
 */
export const LISTED_LOCAL_EVERY = 8;

/**
 * Sweeps between local reads of a checkout a pane shows while native watches cover it (its
 * watcher's change stream says `live`): those report each change as it lands, so this read is only
 * the fallback for an edit under a pruned build dir, as `LISTED_LOCAL_EVERY` is for a listed one.
 */
export const SHOWN_LIVE_LOCAL_EVERY = 4;

/**
 * Sweeps from one local read of a checkout to the next, by how closely it is looked at: every sweep
 * for one a pane shows that no native watch covers, every few for one that is (`live`), and never
 * for one nobody can see, whose watcher and coming back on screen (`ThreadVisibility.revealed`)
 * bring it up to date.
 */
export const localEvery = (attention: Attention, live = false): number => {
  if (attention === "focused" || attention === "shown") return live ? SHOWN_LIVE_LOCAL_EVERY : 1;
  return attention === "listed" ? LISTED_LOCAL_EVERY : Number.POSITIVE_INFINITY;
};

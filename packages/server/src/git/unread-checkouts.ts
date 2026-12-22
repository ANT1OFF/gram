import type { GitState, PrStatus, Thread } from "@gram/contracts";
import { notARepoState, type Pr } from "@gram/git";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { tmpdir } from "node:os";
import { checkoutKey, type Spot, spotKey } from "./checkout-spot.ts";

const unreadState = (branch: string | undefined): GitState =>
  branch === undefined ? notARepoState : { ...notARepoState, branch };

/** What a checkout whose folder is gone reads as: its last state, its PR asked about from its clone. */
export const missingState = (
  pr: Pr["Service"],
  previous: GitState | undefined,
  recorded: { readonly root?: string | undefined; readonly branch?: string | undefined },
  remote: boolean,
) =>
  Effect.gen(function* () {
    const last = previous ?? unreadState(recorded.branch);
    const root = recorded.root;
    const { pr: carried, ...rest } = last;
    let badge = carried;
    if (remote && root !== undefined && carried !== undefined && last.origin !== undefined) {
      const next = yield* pr
        .status(root, { repo: last.origin, number: carried.number, reviews: true })
        .pipe(Effect.option);
      if (Option.isSome(next) && next.value !== undefined) {
        const same = next.value.headRefOid === carried.headRefOid;
        badge = {
          ...next.value,
          headMatches: same
            ? carried.headMatches
            : last.head !== "" && next.value.headRefOid === last.head,
          aheadOfPr: same ? carried.aheadOfPr : false,
        };
      } else if (Option.isSome(next)) badge = undefined;
    }
    return { ...rest, ...(badge === undefined ? {} : { pr: badge }), missing: true } as const;
  });

const standingOf = (carried: PrStatus | undefined) => (state: GitState) => {
  if (state.pr === undefined || carried === undefined) return state;
  if (state.pr.headRefOid !== carried.headRefOid) return state;
  const { headMatches, aheadOfPr } = carried;
  return { ...state, pr: { ...state.pr, headMatches, aheadOfPr } };
};

type Inventory = ReadonlyArray<Thread> | undefined;

/**
 * Reads the pull requests of threads whose machine doesn't answer. A pull request is GitHub's, so
 * its checks and reviews are read from here while the checkout itself waits for its machine.
 */
export const makeOfflineReads = <E, R>(deps: {
  readonly openThreads: Effect.Effect<ReadonlyArray<Thread>, E, R>;
  readonly branchOf: (key: string, inventory: Inventory) => Effect.Effect<string | undefined, E, R>;
  /** The least time between two reads of one checkout's pull requests that nothing asked for. */
  readonly waitBetween: Effect.Effect<Duration.Input>;
  /** Reads them from the folder `cwd`, and answers whether any changed. */
  readonly refreshBound: (
    path: string,
    key: string,
    state: GitState,
    inventory: Inventory,
    cwd: string,
  ) => Effect.Effect<boolean, E, R>;
  /** What `thread` shows of its pull request, on a checkout read as `checkout`. */
  readonly stateOf: (thread: Thread, checkout: GitState) => GitState;
  /** Replaces the checkout's last read state, which every thread on it is shown from. */
  readonly keep: (key: string, state: GitState) => void;
  readonly publish: (thread: Thread, state: GitState) => Effect.Effect<void, E, R>;
}) => {
  const readAt = new Map<string, number>();
  return {
    /** An event named one of its pull requests: the next read doesn't wait. */
    forget: (key: string) => {
      readAt.delete(key);
    },
    refresh: (spot: Spot, previous: GitState | undefined, inventory: Inventory) =>
      Effect.gen(function* () {
        const key = spotKey(spot);
        const now = yield* Clock.currentTimeMillis;
        const wait = Duration.toMillis(yield* deps.waitBetween);
        if (now - (readAt.get(key) ?? -Infinity) < wait) return;
        readAt.set(key, now);
        const { pr: carried, ...checkout } = previous ?? {
          ...unreadState(yield* deps.branchOf(key, inventory)),
          repo: true,
        };
        if (!(yield* deps.refreshBound(spot.path, key, checkout, inventory, tmpdir()))) return;
        const shown = (inventory ?? (yield* deps.openThreads))
          .filter((thread) => checkoutKey(thread) === key && thread.boundPr !== undefined)
          .map((thread) => ({
            thread,
            state: standingOf(carried)(deps.stateOf(thread, checkout)),
          }));
        const newer = shown.find(
          ({ state }) => carried !== undefined && state.pr?.url === carried.url,
        );
        if (previous !== undefined && newer?.state.pr !== undefined)
          deps.keep(key, { ...previous, pr: newer.state.pr });
        for (const { thread, state } of shown) yield* deps.publish(thread, state);
      }),
  };
};

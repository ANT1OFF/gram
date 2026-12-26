import { type Checkout, type HostId, hostOf, InvalidState, type Thread } from "@gram/contracts";
import type { ProfileFile, ProfileRepository } from "@gram/contracts/server";
import type { HostStopRestored } from "@gram/contracts/host";
import * as Effect from "effect/Effect";
import { cloneIdentityOf, cloneUrlOf } from "../host/repos.ts";
import type { RestoreRequest } from "../host/stop.ts";
import type { HostThreadPlaces } from "../host/thread-places.ts";
import type { ProfileRepositories } from "./repositories.ts";

/** What the moved checkouts hold: all their saved work, or for some only what their remote has. */
export type MovedWork = "saved" | "fresh";

/** Puts a thread's folder back on a joined machine from its saved work (`host.stop.restore`). */
export type PutBack = (
  to: HostId,
  request: RestoreRequest,
) => Effect.Effect<HostStopRestored, { readonly message: string }>;

/** What a move hears when a checkout's saved work is there but couldn't be put back. */
export const notPutBack = (why: string): string =>
  `The thread's folder wasn't put back on the new machine: ${why}`;

interface Moving {
  readonly checkout: Checkout;
  readonly repository: ProfileRepository;
}

const refuse = (message: string) => new InvalidState({ message });

/**
 * The checkouts of a profile thread that works in repositories, each with the repository of the
 * profile it was made from, when they can all be made again on another machine: worktrees Gram made
 * from clones, all on one joined machine, with nothing else added to the thread's folders.
 * Undefined for any other thread.
 */
export const movableRepositories = (
  thread: Thread,
  repositories: ReadonlyArray<ProfileRepository>,
): readonly [Moving, ...Moving[]] | undefined => {
  const extra = thread.extraCheckouts ?? [];
  const checkouts = [thread.checkout, ...extra];
  const from = hostOf(thread.checkout);
  if (thread.currentCheckout !== undefined || checkouts.length !== repositories.length)
    return undefined;
  const added = (thread.additionalDirectories ?? []).filter(
    (path) => !extra.some((checkout) => checkout.path === path),
  );
  if (added.length > 0) return undefined;
  const moving: Array<Moving> = [];
  for (const [at, checkout] of checkouts.entries()) {
    const repository = repositories[at];
    if (
      repository === undefined ||
      checkout.kind !== "worktree" ||
      hostOf(checkout) !== from ||
      checkout.cloneIdentity === undefined ||
      checkout.cloneIdentity !== cloneIdentityOf(repository.url)
    )
      return undefined;
    moving.push({ checkout, repository });
  }
  const [first, ...rest] = moving;
  return first === undefined ? undefined : [first, ...rest];
};

/**
 * Makes a thread's checkouts again on `to`: each from its hidden ref or its branch at the remote,
 * or, when neither was ever pushed, afresh as the thread's start made it. Work that was saved and
 * can't be put back fails the move, so it is never replaced by a fresh checkout without a word.
 */
export const makeRepositoriesAgain = (
  deps: {
    readonly repositories: Pick<ProfileRepositories, "prepare" | "discard">;
    readonly putBack: PutBack;
    readonly places: Pick<HostThreadPlaces, "lay">;
  },
  thread: Thread,
  to: HostId,
  moving: readonly [Moving, ...Moving[]],
  files: ReadonlyArray<ProfileFile>,
): Effect.Effect<
  {
    readonly checkouts: readonly [Checkout, ...Checkout[]];
    readonly work: MovedWork;
    readonly discard: Effect.Effect<void>;
  },
  InvalidState
> =>
  Effect.gen(function* () {
    const made: Array<Checkout> = [];
    const discard = Effect.suspend(() =>
      Effect.forEach(made, deps.repositories.discard, { discard: true }),
    );
    let work: MovedWork = "saved";
    const again = ({ checkout, repository }: Moving): Effect.Effect<Checkout, InvalidState> =>
      Effect.gen(function* () {
        const url =
          checkout.cloneIdentity === undefined ? undefined : cloneUrlOf(checkout.cloneIdentity);
        if (url === undefined) return yield* refuse(notPutBack("its repository isn't known."));
        const said = yield* deps
          .putBack(to, {
            threadId: thread.id,
            cwd: checkout.path,
            url,
            pending: true,
            ...(checkout.branch === undefined ? {} : { branch: checkout.branch }),
          })
          .pipe(Effect.mapError((error) => refuse(notPutBack(error.message))));
        if (said.restored) {
          if (said.source === "branch") work = "fresh";
          return { ...checkout, hostId: to };
        }
        if (said.keptGone === true || said.there === true)
          return yield* refuse(notPutBack(said.note ?? "the machine didn't say why."));
        work = "fresh";
        return (yield* deps.repositories.prepare(thread.id, [repository], to)).checkout;
      });
    return yield* Effect.gen(function* () {
      const [first, ...rest] = moving;
      const main = yield* again(first);
      made.push(main);
      for (const each of rest) made.push(yield* again(each));
      if (files.length > 0) yield* deps.places.lay(main.path, files);
      return { checkouts: [main, ...made.slice(1)] as const, work, discard };
    }).pipe(Effect.tapError(() => discard));
  });

/** The thread's record with its other checkouts where `makeRepositoriesAgain` made them. */
export const withMovedCheckouts = (
  thread: Thread,
  [, ...extra]: readonly [Checkout, ...Checkout[]],
): Thread =>
  extra.length === 0
    ? thread
    : {
        ...thread,
        extraCheckouts: extra,
        additionalDirectories: extra.map((checkout) => checkout.path),
      };

import type { BoundPr, Checkout, Thread, ThreadRelocated } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { type BranchAgainst, type MoveEnd, upHandOverOf } from "./move-end.ts";
import { repositoryOfIdentity } from "./repos.ts";

type HandOver = NonNullable<ThreadRelocated["handOver"]>;
type HandedBranch = HandOver["branches"][number];

/** What a move up from this computer brings its provider (`upHandOverFor`). */
export interface UpHandOver {
  /** The one branch it brings, owed to the provider with the switch. */
  readonly handOver?: HandOver;
  /**
   * Why it brings no pull request's branch, in words that say first what to do: said where
   * Gram couldn't name the branch of a pull request the worker follows.
   */
  readonly why?: string;
}

const GITHUB = "github.com/";

const followedOf = (thread: Thread): ReadonlyArray<Pick<BoundPr, "repo" | "number">> => [
  ...(thread.boundPr === undefined || thread.completedReason === "prMerged"
    ? []
    : [thread.boundPr]),
  ...(thread.extraPrs ?? []),
];

const UNPUSHED =
  "this computer has commits on it that aren't pushed yet: have the worker push them first, then move it";
const BEHIND =
  "GitHub has commits on it that this computer's branch doesn't: have the worker pull them, then move it. If someone else pushed them, a hosted machine can't push that branch at all";
const WHY: Readonly<Record<Exclude<BranchAgainst, "same">, string>> = {
  ahead: UNPUSHED,
  behind: BEHIND,
  apart: BEHIND,
  elsewhere:
    "the worker's folder isn't on that branch now: have it switch back to it first, then move it",
  unread: "this computer couldn't read that branch's commit: try the move again",
};

const pullRequestBranchOf = (
  source: MoveEnd,
  folder: Checkout,
  followed: ReadonlyArray<Pick<BoundPr, "repo" | "number">>,
): Effect.Effect<{ readonly branch: HandedBranch } | { readonly why: string } | undefined> =>
  Effect.gen(function* () {
    const repository =
      folder.cloneIdentity === undefined ? undefined : repositoryOfIdentity(folder.cloneIdentity);
    const { branch } = folder;
    if (
      repository === undefined ||
      !repository.startsWith(GITHUB) ||
      branch === undefined ||
      folder.kind !== "worktree" ||
      folder.untrusted === true ||
      source.pullRequestHead === undefined ||
      source.branchAgainst === undefined
    )
      return undefined;
    const name = repository.slice(GITHUB.length);
    const asked = followed.filter((pr) => pr.repo.toLowerCase() === name);
    if (asked.length === 0) return undefined;
    let unread = false;
    for (const pr of asked) {
      const found = yield* source.pullRequestHead(folder.path, name, pr.number);
      if (found === undefined) unread = true;
      if (found?.open !== true || !found.sameRepository || found.branch !== branch) continue;
      if (found.head === undefined) {
        unread = true;
        continue;
      }
      const against = yield* source.branchAgainst(folder.path, branch, found.head);
      if (against !== "same") return { why: WHY[against] };
      return { branch: { repository, branch, head: found.head, pullRequest: pr.number } };
    }
    return {
      why: unread
        ? "GitHub couldn't be asked about its pull request: try the move again"
        : "its pull request isn't open from this branch on GitHub",
    };
  });

/**
 * What a worker moved up from this computer brings its provider. Its main folder's branch as
 * this computer proves it (`upHandOverOf`), as before. Failing that, where the provider takes a
 * pull request's branch (`pullRequests`, `sharing.movesUpPullRequests`), the branch of an open
 * pull request the worker follows, with that pull request's number. Following it (`boundPr`,
 * `extraPrs`) only decides when to ask: the branch is named only where GitHub, read with this
 * computer's own sign-in, has that pull request open, from a branch of the main folder's own
 * repository, and that branch is the one Gram gave the folder (`Checkout.branch`, its own record,
 * never what an agent says); and only at the commit GitHub has it at, which must be exactly this
 * computer's own branch's, the folder still on it. Anything else is `why`, in words that say what
 * to do first. The provider proves the rest on GitHub's own record before the new machine may
 * push it.
 */
export const upHandOverFor = (
  source: MoveEnd,
  thread: Thread,
  folder: Checkout,
  from: string,
  pullRequests: boolean,
): Effect.Effect<UpHandOver> =>
  Effect.gen(function* () {
    const proven = yield* upHandOverOf(source, folder, from);
    if (proven !== undefined) return { handOver: proven };
    if (!pullRequests) return {};
    const named = yield* pullRequestBranchOf(source, folder, followedOf(thread));
    if (named === undefined) return {};
    if ("why" in named) return { why: named.why };
    return { handOver: { machine: from, up: true, branches: [named.branch] } };
  });

import type { BoundPr, Checkout, Thread, ThreadRelocated } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { type BranchAgainst, type MoveEnd, upHandOverOf } from "./move-end.ts";
import { repositoryOfIdentity } from "./repos.ts";

type HandOver = NonNullable<ThreadRelocated["handOver"]>;

/**
 * A pull request's branch a move up hands over, as the person's card names it: the repository
 * (`host/owner/name`), the branch, the commit, and the pull request's number and title as
 * GitHub gives them.
 */
export interface HandedPullRequest {
  readonly repository: string;
  readonly branch: string;
  readonly head: string;
  readonly pullRequest: number;
  readonly title: string;
}

/** What a move up from this computer brings its provider (`upHandOverFor`). */
export interface UpHandOver {
  /** The one branch it brings, owed to the provider with the switch. */
  readonly handOver?: HandOver;
  /** That branch, where it is a pull request's: the person approves exactly this. */
  readonly pullRequest?: HandedPullRequest;
  /**
   * Why it brings no pull request's branch, in words that say first what to do: said where
   * Gram couldn't name the branch of a pull request the worker follows.
   */
  readonly why?: string;
}

const GITHUB = "github.com/";

/** How long after the move a pull request's branch is still handed over; then it expires. */
export const PULL_REQUEST_HAND_OVER_LASTS_MS = 60 * 60_000;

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
const NOT_OPEN = "its pull request isn't open from this branch on GitHub";
const UNASKED = "GitHub couldn't be asked about its pull request: try the move again";
const PLAIN_BRANCH = /^[A-Za-z0-9._/-]{1,255}$/;
const UNPLAIN =
  "its branch's name has characters the person's card can't show plainly (only letters, digits and . _ / -): push it under a plain name and open the pull request from that, then move it";
const TITLE_SHOWN = 80;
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
): Effect.Effect<HandedPullRequest | { readonly why: string } | undefined> =>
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
    if (!PLAIN_BRANCH.test(branch)) return { why: UNPLAIN };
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
      return { repository, branch, head: found.head, pullRequest: pr.number, title: found.title };
    }
    return { why: unread ? UNASKED : NOT_OPEN };
  });

/**
 * What a worker moved up from this computer brings its provider. Its main folder's branch as
 * this computer proves it (`upHandOverOf`), as before. Failing that, where the provider takes a
 * pull request's branch (`pullRequests`, `sharing.movesUpPullRequests`), the branch of an open
 * pull request the worker follows, with that pull request's number (`pullRequest`). Following it
 * (`boundPr`, `extraPrs`) only decides when to ask. The branch is named only where github.com,
 * read with this computer's own sign-in, has that pull request open (a draft included), from a
 * branch of the main folder's own repository, and that branch is the folder's (`Checkout.branch`);
 * and only at the commit GitHub has it at, which must be exactly this computer's own branch's, the
 * folder still on it. An agent can choose that branch (a worker spawned on an existing branch, a
 * worktree moved to), so the person's card names what is handed over and the move hands over only
 * what was approved (`approvedHandOver`). Anything else is `why`, in words that say what to do
 * first. The provider proves the rest on GitHub's own record before the new machine may push it.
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
    const { repository, branch, head, pullRequest } = named;
    return {
      handOver: {
        machine: from,
        up: true,
        branches: [{ repository, branch, head, pullRequest }],
        ...(folder.repoRoot === undefined ? {} : { clone: folder.repoRoot }),
      },
      pullRequest: named,
    };
  });

const sameHanded = (a: HandedPullRequest, b: HandedPullRequest) =>
  a.repository === b.repository &&
  a.branch === b.branch &&
  a.head === b.head &&
  a.pullRequest === b.pullRequest &&
  a.title === b.title;

/**
 * A pull request's title as the card shows it: an inert value, never words of the card's own.
 * Control, format, bidirectional and line-separating characters and every kind of quote go, white
 * space runs become one space, and it is cut to 80 characters.
 */
export const cardTitleOf = (title: string): string => {
  const plain = title
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/["'`\u00ab\u00bb\u2018-\u201f\u2039\u203a\u2e42\u301d-\u301f\uff02\uff07]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  return plain.length <= TITLE_SHOWN ? plain : `${plain.slice(0, TITLE_SHOWN - 1).trimEnd()}…`;
};

/**
 * The move card's words for the pull request's branch a move up hands over to `to`: one fixed
 * sentence of what approving does, then the values it is bound to, each after its label, the
 * repository, number and branch in full (a branch is named only in plain characters,
 * `upHandOverFor`), and last the title as GitHub has it (`cardTitleOf`), in quotes.
 */
export const handedPullRequestLine = (handed: HandedPullRequest, to: string): string =>
  `Approving hands pushing one branch over to ${to}: from there the worker may push it, force-pushes included, once its provider finds on GitHub that only you pushed it. Repository: ${handed.repository.replace(/^github\.com\//, "")}. Pull request: #${handed.pullRequest}. Branch: ${handed.branch}. Its title on GitHub: "${cardTitleOf(handed.title)}".`;

/**
 * What changed of a pull request's branch the person approved handing over, read again as the
 * move starts (`up`): undefined when nothing did, else what, in words that say what to do.
 */
export const handOverChange = (up: UpHandOver, approved: HandedPullRequest): string | undefined => {
  const now = up.pullRequest;
  if (now === undefined)
    return up.handOver !== undefined
      ? undefined
      : (up.why ?? "its pull request's branch can no longer be handed over");
  const changed = (
    [
      ["repository", now.repository !== approved.repository],
      ["branch", now.branch !== approved.branch],
      ["pull request", now.pullRequest !== approved.pullRequest],
      ["commit", now.head !== approved.head],
      ["title", now.title !== approved.title],
    ] as const
  )
    .filter(([, differs]) => differs)
    .map(([what]) => what);
  return changed.length === 0
    ? undefined
    : `its pull request's ${changed.join(", ")} changed since the card was approved`;
};

/**
 * What a move up hands over, held to the person's approval: a pull request's branch only when
 * the card approved exactly that repository, branch, commit, number and title (`approved`);
 * a branch this computer proves as before. Otherwise nothing.
 */
export const approvedHandOver = (
  up: UpHandOver,
  approved: HandedPullRequest | undefined,
): HandOver | undefined => {
  if (up.pullRequest === undefined) return up.handOver;
  return approved !== undefined && sameHanded(up.pullRequest, approved) ? up.handOver : undefined;
};

/**
 * Whether a pull request's branch owed to the provider may still be sent, asked again at each
 * send (`WorkerAdmission.handOver`): undefined when it may; `unknown` to ask again later (GitHub
 * or this computer couldn't be read); or why it never will be, which is final. Nothing recorded
 * is taken on its word: GitHub must still have the pull request open from that branch of the same
 * repository at the commit recorded, and this computer's clone (`clone`) its branch there too,
 * within `PULL_REQUEST_HAND_OVER_LASTS_MS` of the move (`movedAt`).
 */
export const stillHandedUp = (
  source: MoveEnd,
  owed: HandOver,
  movedAt: number,
  now: number,
): Effect.Effect<undefined | "unknown" | { readonly refused: string }> =>
  Effect.gen(function* () {
    const numbered = owed.branches.filter((branch) => branch.pullRequest !== undefined);
    if (numbered.length === 0) return undefined;
    if (now - movedAt > PULL_REQUEST_HAND_OVER_LASTS_MS)
      return {
        refused: `its pull request's branch wasn't taken within ${PULL_REQUEST_HAND_OVER_LASTS_MS / 60_000} minutes of the move, so it isn't handed over: move the worker back to push it, or move it again`,
      };
    const { clone } = owed;
    if (
      clone === undefined ||
      source.pullRequestHead === undefined ||
      source.branchHead === undefined
    )
      return { refused: "this computer can no longer check its pull request's branch" };
    for (const { repository, branch, head, pullRequest } of numbered) {
      if (!repository.startsWith(GITHUB) || head === undefined || pullRequest === undefined)
        return { refused: NOT_OPEN };
      const found = yield* source.pullRequestHead(
        clone,
        repository.slice(GITHUB.length),
        pullRequest,
      );
      if (found === undefined) return "unknown";
      if (!found.open || !found.sameRepository || found.branch !== branch)
        return { refused: `${NOT_OPEN} any more` };
      if (found.head !== head)
        return {
          refused: `${branch} moved on GitHub since the move: move the worker back to push it`,
        };
      const local = yield* source.branchHead(clone, branch);
      if (local === undefined) return "unknown";
      if (local !== head)
        return {
          refused: `${branch} moved on this computer since the move: move the worker back to push it`,
        };
    }
    return undefined;
  });

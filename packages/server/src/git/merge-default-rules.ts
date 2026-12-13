import {
  MAX_MERGE_INTENT_SEEN,
  mergesWhenReadyByDefault,
  samePr,
  type GitState,
  type OrchestratorCharter,
  type PrStatus,
  type Thread,
} from "@gram/contracts";
import { repoFromPrUrl, type PrHead } from "@gram/git";
import { bindingOf, isMainPr, type PrRef } from "./extra-prs.ts";

const seen = (thread: Thread, pr: PrRef): boolean =>
  (thread.mergeIntentSeen ?? []).some((each) => samePr(each, pr));

const seenFull = (thread: Thread): boolean =>
  (thread.mergeIntentSeen ?? []).length >= MAX_MERGE_INTENT_SEEN;

/**
 * `thread` recording that `pr` had a merge intent armed or stopped on it. Nothing is ever dropped:
 * a full record stays as it is, and the merge default then arms nothing more on the thread.
 */
export const withMergeIntentSeen = (thread: Thread, pr: PrRef): Thread =>
  seen(thread, pr) || seenFull(thread)
    ? thread
    : {
        ...thread,
        mergeIntentSeen: [...(thread.mergeIntentSeen ?? []), { repo: pr.repo, number: pr.number }],
      };

const branchesOf = (thread: Thread): ReadonlyArray<string> =>
  [thread.checkout.branch, ...(thread.extraCheckouts ?? []).map((each) => each.branch)].filter(
    (branch): branch is string => branch !== undefined,
  );

/**
 * Whether any other thread, archived ones included, has a say in `pr`: it binds or follows it, a
 * merge intent was armed or stopped on it there, or it works on a branch of the same name. The
 * default then leaves the PR to people and agents, since its owner can't be told apart.
 */
export const claimedElsewhere = (
  thread: Thread,
  threads: ReadonlyArray<Thread>,
  pr: PrRef,
  headRef: string | undefined,
): boolean =>
  threads.some(
    (other) =>
      other.id !== thread.id &&
      (bindingOf(other, pr) !== undefined ||
        seen(other, pr) ||
        (headRef !== undefined && branchesOf(other).includes(headRef))),
  );

/**
 * Why the merge default may not arm `pr` on `thread` from what the thread and the others say, or
 * `undefined`. Only a live worker's own main pull request qualifies: from its checkout's branch,
 * bound as its main PR with no merge intent or the PR of its branch while it binds none, never one
 * it follows, never one with an intent armed or stopped on it before, and claimed by no other
 * thread. Checked on the candidate, before the write and again inside it.
 */
export const defaultArmThreadRefusal = (
  thread: Thread,
  threads: ReadonlyArray<Thread>,
  pr: PrRef,
  headRef: string | undefined,
): string | undefined => {
  if (thread.parked || thread.spawnedBy === undefined || thread.workspaceId === undefined)
    return "The thread isn't a live worker.";
  if (headRef === undefined || headRef !== thread.checkout.branch)
    return "This pull request isn't from the worker's own branch.";
  if (thread.boundPr !== undefined && !isMainPr(thread, pr))
    return "This isn't the worker's main pull request.";
  if (bindingOf(thread, pr)?.mergeWhenReady !== undefined)
    return "This pull request already has a merge intent.";
  if (seenFull(thread)) return "The thread's record of merge intents is full.";
  if (seen(thread, pr)) return "A merge intent was armed or stopped on this pull request before.";
  if (claimedElsewhere(thread, threads, pr, headRef))
    return "Another thread binds this pull request, stopped or armed it, or shares its branch.";
  return undefined;
};

/**
 * The PR of a worker's state the merge default would try to arm: its main one only, open, fresh and
 * out of draft as published, that `defaultArmThreadRefusal` lets through.
 */
export const defaultArmCandidates = (
  thread: Thread,
  state: Pick<GitState, "pr">,
  threads: ReadonlyArray<Thread> = [],
): ReadonlyArray<{ readonly pr: PrRef; readonly badge: PrStatus }> => {
  const badge = state.pr;
  const repo = badge === undefined ? undefined : repoFromPrUrl(badge.url);
  if (
    badge === undefined ||
    repo === undefined ||
    badge.state !== "OPEN" ||
    badge.isDraft ||
    badge.stale !== undefined
  )
    return [];
  const pr = { repo, number: badge.number };
  return defaultArmThreadRefusal(thread, threads, pr, badge.headRef) === undefined
    ? [{ pr, badge }]
    : [];
};

/**
 * Why the merge default may not arm `pr` as GitHub describes it now (`live`), or `undefined`: open,
 * not a draft, not from a fork, in the worker's checkout's repository (`origin`), and opened after
 * the worker started, so a PR it took over from another thread never qualifies. Whatever GitHub
 * didn't say refuses. Its branch is `defaultArmThreadRefusal`'s, given the live `headRefName`.
 */
export const defaultArmLiveRefusal = (
  thread: Thread,
  pr: PrRef,
  live: PrHead | undefined,
  origin: string | undefined,
): string | undefined => {
  const opened = live?.createdAt === undefined ? Number.NaN : Date.parse(live.createdAt);
  if (
    live === undefined ||
    live.state !== "OPEN" ||
    live.isDraft !== false ||
    live.fork ||
    live.repo.toLowerCase() !== pr.repo.toLowerCase()
  )
    return "GitHub doesn't show this pull request open and out of draft.";
  if (origin === undefined || origin.toLowerCase() !== pr.repo.toLowerCase())
    return "This pull request isn't in the worker's own repository.";
  if (!(opened >= thread.createdAt))
    return "This pull request was opened before the worker started.";
  return undefined;
};

/** Why the merge default may not arm `pr` inside the write, beyond the thread's own say. */
export const defaultArmRefusal = (
  thread: Thread,
  threads: ReadonlyArray<Thread>,
  pr: PrRef,
  headRef: string | undefined,
  charter: Pick<OrchestratorCharter, "autonomy" | "mergeDefault"> | undefined,
): string | undefined =>
  charter === undefined || !mergesWhenReadyByDefault(charter)
    ? "The workspace no longer merges when ready."
    : defaultArmThreadRefusal(thread, threads, pr, headRef);

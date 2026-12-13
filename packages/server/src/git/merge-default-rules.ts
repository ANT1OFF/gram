import {
  MAX_ARMED_BY_DEFAULT,
  MAX_MERGE_DECLINED,
  mergesWhenReadyByDefault,
  samePr,
  type GitState,
  type OrchestratorCharter,
  type PrStatus,
  type Thread,
} from "@gram/contracts";
import { repoFromPrUrl } from "@gram/git";
import { bindingOf, type PrRef } from "./extra-prs.ts";

const listed = (list: ReadonlyArray<PrRef> | undefined, pr: PrRef): boolean =>
  (list ?? []).some((each) => samePr(each, pr));

const withListed = (list: ReadonlyArray<PrRef> | undefined, pr: PrRef, max: number) =>
  [...(list ?? []).filter((each) => !samePr(each, pr)), { repo: pr.repo, number: pr.number }].slice(
    -max,
  );

/** `thread` remembering that the merge default armed `pr`, the oldest forgotten past the cap. */
export const withArmedByDefault = (thread: Thread, pr: PrRef): Thread => ({
  ...thread,
  armedByDefault: withListed(thread.armedByDefault, pr, MAX_ARMED_BY_DEFAULT),
});

/** `thread` remembering that someone stopped `pr`'s merge, so the default never arms it. */
export const withMergeDeclined = (thread: Thread, pr: PrRef): Thread => ({
  ...thread,
  mergeDeclined: withListed(thread.mergeDeclined, pr, MAX_MERGE_DECLINED),
});

/** `thread` with `pr` off its declined list: someone armed it again. */
export const withoutMergeDeclined = (thread: Thread, pr: PrRef): Thread => {
  if (!listed(thread.mergeDeclined, pr)) return thread;
  const { mergeDeclined, ...rest } = thread;
  const kept = (mergeDeclined ?? []).filter((each) => !samePr(each, pr));
  return kept.length === 0 ? rest : { ...rest, mergeDeclined: kept };
};

/**
 * Whether `badge` is a PR the worker made: its head is one of the worker's own branches, in its
 * checkout or another repo's. Following a PR, as a worker may for its CI, is no mandate to merge it.
 */
export const isWorkersOwnPr = (
  thread: Thread,
  badge: Pick<PrStatus, "headRef">,
  branch?: string | undefined,
): boolean => {
  const branches = [
    branch,
    thread.checkout.branch,
    ...(thread.extraCheckouts ?? []).map((each) => each.branch),
  ];
  return badge.headRef !== undefined && branches.includes(badge.headRef);
};

/** Whether another thread, live or parked, holds a merge intent on `pr`, which the default leaves. */
export const intentElsewhere = (
  thread: Thread,
  threads: ReadonlyArray<Thread>,
  pr: PrRef,
): boolean =>
  threads.some(
    (other) =>
      other.id !== thread.id &&
      (bindingOf(other, pr)?.mergeWhenReady !== undefined ||
        (!other.parked && bindingOf(other, pr) !== undefined)),
  );

/**
 * The PRs of a worker's state the merge default would arm: open, fresh, not drafts, from one of the
 * worker's own branches, bound with no merge intent (or its branch's PR while it binds none), with
 * no intent on any other thread's binding, nobody having stopped their merge, and never armed by
 * the default before.
 */
export const defaultArmCandidates = (
  thread: Thread,
  state: Pick<GitState, "pr" | "extraPrs" | "branch">,
  threads: ReadonlyArray<Thread> = [],
): ReadonlyArray<{ readonly pr: PrRef; readonly badge: PrStatus }> => {
  if (thread.parked || thread.spawnedBy === undefined || thread.workspaceId === undefined)
    return [];
  const badges = [...(state.pr === undefined ? [] : [state.pr]), ...(state.extraPrs ?? [])];
  return badges.flatMap((badge) => {
    const repo = repoFromPrUrl(badge.url);
    if (repo === undefined || badge.state !== "OPEN" || badge.isDraft || badge.stale !== undefined)
      return [];
    const pr = { repo, number: badge.number };
    const binding = bindingOf(thread, pr);
    if (binding === undefined ? thread.boundPr !== undefined : binding.mergeWhenReady !== undefined)
      return [];
    if (!isWorkersOwnPr(thread, badge, state.branch)) return [];
    if (listed(thread.armedByDefault, pr) || listed(thread.mergeDeclined, pr)) return [];
    if (intentElsewhere(thread, threads, pr)) return [];
    return [{ pr, badge }];
  });
};

/**
 * Why the merge default may not arm `pr` on `thread` as the write stands, or `undefined`: the
 * workspace still merges when ready, the thread binds it with no intent (or binds nothing it would
 * replace), and nobody stopped it since the candidate was read. Checked inside the arming write, so a
 * stale read arms nothing.
 */
export const defaultArmRefusal = (
  thread: Thread,
  pr: PrRef,
  charter: Pick<OrchestratorCharter, "autonomy" | "mergeDefault"> | undefined,
): string | undefined => {
  if (charter === undefined || !mergesWhenReadyByDefault(charter))
    return "The workspace no longer merges when ready.";
  const binding = bindingOf(thread, pr);
  if (binding === undefined && thread.boundPr !== undefined)
    return "The thread follows another pull request now, which arming this one would replace.";
  if (binding?.mergeWhenReady !== undefined) return "This pull request already has a merge intent.";
  if (listed(thread.mergeDeclined, pr) || listed(thread.armedByDefault, pr))
    return "Someone stopped this pull request's merge, or the default armed it before.";
  return undefined;
};

/**
 * Why the merge default may not arm `pr` given what is published of it now, or `undefined`: it is
 * open, fresh, not a draft and from one of the worker's own branches, and no other thread holds an
 * intent on it. Read just ahead of the arming write, which checks the rest (`defaultArmRefusal`).
 */
export const defaultArmBadgeRefusal = (
  thread: Thread,
  threads: ReadonlyArray<Thread>,
  badges: ReadonlyArray<PrStatus | undefined>,
  pr: PrRef,
  branch?: string | undefined,
): string | undefined => {
  const badge = badges.find(
    (each) =>
      each !== undefined &&
      each.number === pr.number &&
      repoFromPrUrl(each.url)?.toLowerCase() === pr.repo.toLowerCase(),
  );
  if (badge === undefined || badge.state !== "OPEN" || badge.isDraft || badge.stale !== undefined)
    return "This pull request isn't open, fresh and out of draft as Gram last saw it.";
  if (!isWorkersOwnPr(thread, badge, branch))
    return "This pull request isn't from one of the worker's own branches.";
  if (intentElsewhere(thread, threads, pr))
    return "Another thread follows this pull request or holds its merge.";
  return undefined;
};

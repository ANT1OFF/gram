import type { BoundPr, Thread } from "@gram/contracts";
import type { PrRef } from "./extra-prs.ts";
import type { PrWatch } from "./pr-watches.ts";

/** What an event can be about, in the order a wait lists them (`kind` in `repo-events`). */
export const REPO_EVENT_KINDS = ["pull_request", "check", "review", "comment"] as const;
export type RepoEventKind = (typeof REPO_EVENT_KINDS)[number];

/** A pull request an agent waits on, and the kinds of event that can end the wait. */
export interface RepoWait {
  /** `owner/name`, in lower case: GitHub ignores a repository's case. */
  readonly repo: string;
  readonly number: number;
  /** Its head branch, once known: a check on a fork's pull request names no number. */
  readonly branch?: string | undefined;
  readonly kinds: ReadonlyArray<RepoEventKind>;
}

const kindsOf = (on: {
  readonly checks: boolean;
  readonly reviews: boolean;
}): ReadonlyArray<RepoEventKind> =>
  REPO_EVENT_KINDS.filter(
    (kind) => kind === "pull_request" || (kind === "check" ? on.checks : on.reviews),
  );

const boundKinds = (thread: Thread, pr: BoundPr): ReadonlyArray<RepoEventKind> => {
  const merging = pr.mergeWhenReady !== undefined;
  const babysat = thread.babysit?.phase === "watching" && pr === thread.boundPr;
  const checks = pr.monitor || merging || babysat;
  const reviews = pr.reviewMonitor === true || merging || babysat;
  return checks || reviews ? kindsOf({ checks, reviews }) : [];
};

/**
 * The pull requests `threads` wait on: those a wake or a dependency watches (`watches`), and those
 * a thread monitors, babysits or merges when ready. A parked thread waits for nothing until it
 * comes back. Sorted, so an unchanged answer reads the same.
 */
export const repoWaitsOf = (
  threads: ReadonlyArray<Thread>,
  watches: (threadId: Thread["id"]) => ReadonlyArray<PrWatch>,
  branchOf: (ref: PrRef) => string | undefined,
): ReadonlyArray<RepoWait> => {
  const waits = new Map<string, { readonly ref: PrRef; readonly kinds: Set<RepoEventKind> }>();
  const add = (ref: PrRef, kinds: ReadonlyArray<RepoEventKind>) => {
    if (kinds.length === 0) return;
    const repo = ref.repo.toLowerCase();
    const key = `${repo}#${ref.number}`;
    const wait = waits.get(key) ?? { ref: { repo, number: ref.number }, kinds: new Set() };
    for (const kind of kinds) wait.kinds.add(kind);
    waits.set(key, wait);
  };
  for (const thread of threads) {
    if (thread.parked) continue;
    for (const watch of watches(thread.id)) {
      add(
        watch,
        kindsOf({
          checks: watch.endsOn?.includes("checksSettled") === true,
          reviews: watch.endsOn?.includes("verdict") === true,
        }),
      );
    }
    for (const pr of [thread.boundPr, ...(thread.extraPrs ?? [])]) {
      if (pr !== undefined) add(pr, boundKinds(thread, pr));
    }
  }
  return [...waits.values()]
    .map(({ ref, kinds }): RepoWait => {
      const branch = branchOf(ref);
      return {
        repo: ref.repo,
        number: ref.number,
        ...(branch === undefined ? {} : { branch }),
        kinds: REPO_EVENT_KINDS.filter((kind) => kinds.has(kind)),
      };
    })
    .toSorted((a, b) => (a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : a.number - b.number));
};

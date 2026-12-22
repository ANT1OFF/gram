import type { BoundPr, Thread } from "@gram/contracts";
import type { PrRef } from "./extra-prs.ts";
import type { PrWatch } from "./pr-watches.ts";

/** What an event can be about, in the order a wait lists them (`kind` in `repo-events`). */
export const REPO_EVENT_KINDS = ["pull_request", "check", "review", "comment"] as const;
export type RepoEventKind = (typeof REPO_EVENT_KINDS)[number];

/** How many pull requests a server names; it keeps looking for the rest while it runs. */
export const REPO_WAITS_MAX = 200;

/** A pull request an agent waits on, and the kinds of event that can end the wait. */
export interface RepoWait {
  /** `owner/name`, in lower case: GitHub ignores a repository's case. */
  readonly repo: string;
  readonly number: number;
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
  const reviews = pr.reviewMonitor === true || merging || babysat;
  const checks = pr.monitor || reviews;
  return checks || reviews ? kindsOf({ checks, reviews }) : [];
};

/**
 * The pull requests `threads` wait on: those a wake or a dependency watches (`watches`), and those
 * a thread monitors, babysits or merges when ready, unless it is `over`. A parked thread waits for
 * nothing until it comes back. At most `REPO_WAITS_MAX`, those of the threads last active, sorted so
 * an unchanged answer reads the same.
 */
export const repoWaitsOf = (
  threads: ReadonlyArray<Thread>,
  watches: (threadId: Thread["id"]) => ReadonlyArray<PrWatch>,
  over: (ref: PrRef) => boolean,
): ReadonlyArray<RepoWait> => {
  const waits = new Map<string, { readonly ref: PrRef; readonly kinds: Set<RepoEventKind> }>();
  const add = (ref: PrRef, kinds: ReadonlyArray<RepoEventKind>) => {
    if (kinds.length === 0 || over(ref)) return;
    const repo = ref.repo.toLowerCase();
    const key = `${repo}#${ref.number}`;
    const wait = waits.get(key) ?? { ref: { repo, number: ref.number }, kinds: new Set() };
    for (const kind of kinds) wait.kinds.add(kind);
    waits.set(key, wait);
  };
  for (const thread of threads.toSorted((a, b) => b.lastActivityAt - a.lastActivityAt)) {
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
    .slice(0, REPO_WAITS_MAX)
    .map(({ ref, kinds }): RepoWait => {
      return {
        repo: ref.repo,
        number: ref.number,
        kinds: REPO_EVENT_KINDS.filter((kind) => kinds.has(kind)),
      };
    })
    .toSorted((a, b) => (a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : a.number - b.number));
};

import {
  armedFollowerOf,
  MAX_EXTRA_PRS,
  MAX_HIDDEN_PRS,
  narrowHiddenPrs,
  samePr,
  type BoundPr,
  type HiddenPr,
  type MergeIntent,
  type MonitorMark,
  type PrStatus,
  type Thread,
  type ThreadId,
} from "@gram/contracts";
import { repoFromPrUrl } from "@gram/git";
import * as Effect from "effect/Effect";

export type PrRef = Pick<BoundPr, "repo" | "number">;

/** Whether `badge` is `pr`'s: numbers are local to a repository, so the same one elsewhere isn't. */
export const isBadgeOf = (
  badge: Pick<PrStatus, "number" | "url">,
  pr: { readonly repo: string; readonly number: number },
): boolean =>
  badge.number === pr.number && repoFromPrUrl(badge.url)?.toLowerCase() === pr.repo.toLowerCase();

/** The edited thread, or why the edit was refused. */
export type PrEdit =
  | { readonly thread: Thread; readonly refused?: never }
  | { readonly refused: string; readonly thread?: never };

const label = (ref: PrRef) => `${ref.repo}#${ref.number}`;

/** Replacing the main PR must not silently erase an armed merge, including a held one. */
export const rebindBlocker = (thread: Thread, ref: PrRef): string | undefined =>
  thread.boundPr?.mergeWhenReady !== undefined && !samePr(thread.boundPr, ref)
    ? `merge_when_ready is armed on ${label(thread.boundPr)}; wait for it to merge or explicitly disable it before rebinding. Use pr_bind add: true to follow another PR meanwhile.`
    : undefined;

/**
 * A binding whose dependencies its orchestrator declared (`depends_on`) can't be dropped or replaced
 * by its own thread: that would drop them, and with them the merge order they hold.
 */
export const dependencyBlocker = (thread: Thread): string | undefined => {
  const declared = (thread.boundPr?.dependsOn ?? []).filter(
    (each) => each.setBy === "orchestrator",
  );
  if (thread.boundPr === undefined || declared.length === 0) return undefined;
  return `Your orchestrator declared that ${label(thread.boundPr)} depends on ${declared.map(label).join(", ")}; only it can drop that (depends_on remove: true), so this binding stays.`;
};

/**
 * Where `merge_when_ready` arms `ref` on `thread`: in place when the thread binds it, else as its
 * main PR, unless making it main would drop an armed main PR or the dependencies its orchestrator
 * declared there, when it is followed beside the main PR instead. So one thread can have several
 * PRs armed at once.
 */
export const armingSite = (thread: Thread, ref: PrRef, byOrchestrator: boolean): PrEdit => {
  if (bindingOf(thread, ref) !== undefined || thread.boundPr === undefined) return { thread };
  const keepsMain =
    rebindBlocker(thread, ref) !== undefined ||
    (!byOrchestrator && dependencyBlocker(thread) !== undefined);
  return keepsMain ? addExtraPr(thread, ref, false) : { thread };
};

/**
 * The hold a new merge intent on `thread`'s pull requests starts with: the one its orchestrator gave
 * at spawn (`spawnedBy.mergeHold`), as the orchestrator's own; `undefined` without one.
 */
export const heldAtSpawn = (
  thread: Thread,
  now: number,
): Pick<MergeIntent, "hold" | "holdWaitsOn" | "heldBy" | "heldAt" | "after"> | undefined => {
  const held = thread.spawnedBy?.mergeHold;
  return held === undefined
    ? undefined
    : {
        hold: held.reason,
        heldBy: "orchestrator",
        heldAt: now,
      };
};

/** When a merge's `hold` was set: kept while the hold says the same, now when it changes. */
export const heldAtOf = (
  hold: string | undefined,
  current: (Pick<MergeIntent, "hold" | "heldAt"> & { readonly setAt?: number }) | undefined,
  now: number,
): number | undefined =>
  hold === undefined ? undefined : hold === current?.hold ? (current.heldAt ?? current.setAt) : now;

export const validPrRef = (ref: PrRef): boolean =>
  /^[\w.-]+\/[\w.-]+$/.test(ref.repo) && Number.isSafeInteger(ref.number) && ref.number > 0;

const withExtras = (thread: Thread, extras: ReadonlyArray<BoundPr>): Thread => {
  const { extraPrs, ...rest } = thread;
  void extraPrs;
  return extras.length === 0 ? rest : { ...rest, extraPrs: extras };
};

export const addExtraPr = (thread: Thread, ref: PrRef, monitor: boolean): PrEdit => {
  const extras = thread.extraPrs ?? [];
  if (thread.boundPr !== undefined && samePr(thread.boundPr, ref)) {
    return { refused: `${label(ref)} is already this thread's pull request` };
  }
  if (extras.some((extra) => samePr(extra, ref))) {
    return { refused: `${label(ref)} is already followed by this thread` };
  }
  if (extras.length >= MAX_EXTRA_PRS) {
    return { refused: `a thread follows at most ${MAX_EXTRA_PRS} extra pull requests` };
  }
  return {
    thread: withExtras(thread, [...extras, { repo: ref.repo, number: ref.number, monitor }]),
  };
};

/** Unfollowing a PR the thread doesn't follow changes nothing. */
export const removeExtraPr = (thread: Thread, ref: PrRef): Thread =>
  withExtras(
    thread,
    (thread.extraPrs ?? []).filter((extra) => !samePr(extra, ref)),
  );

/** The binding of `ref` on `thread`, main or extra; `undefined` when it binds no such PR. */
export const bindingOf = (thread: Thread, ref: PrRef): BoundPr | undefined =>
  thread.boundPr !== undefined && samePr(thread.boundPr, ref)
    ? thread.boundPr
    : thread.extraPrs?.find((extra) => samePr(extra, ref));

/** Whether `ref` is `thread`'s main PR. */
export const isMainPr = (thread: Thread, ref: PrRef): boolean =>
  thread.boundPr !== undefined && samePr(thread.boundPr, ref);

/** Every PR `thread` binds, main first. */
export const bindingsOf = (thread: Thread): ReadonlyArray<BoundPr> => [
  ...(thread.boundPr === undefined ? [] : [thread.boundPr]),
  ...(thread.extraPrs ?? []),
];

/**
 * `thread` with the binding of `ref`, main or extra, changed by `change` in place: never moved,
 * promoted or added. The same thread when it binds no such PR.
 */
export const editBinding = (
  thread: Thread,
  ref: PrRef,
  change: (bound: BoundPr) => BoundPr,
): Thread => {
  if (isMainPr(thread, ref)) return { ...thread, boundPr: change(thread.boundPr!) };
  const extras = thread.extraPrs;
  if (extras === undefined || !extras.some((extra) => samePr(extra, ref))) return thread;
  return {
    ...thread,
    extraPrs: extras.map((extra) => (samePr(extra, ref) ? change(extra) : extra)),
  };
};

/** `editBinding`, refused when the thread binds no such PR. */
export const editPr =
  (ref: PrRef, change: (bound: BoundPr) => BoundPr) =>
  (thread: Thread): PrEdit =>
    bindingOf(thread, ref) === undefined
      ? { refused: `${label(ref)} isn't bound to this thread` }
      : { thread: editBinding(thread, ref, change) };

const MARK_KEYS = [
  "head",
  "ci",
  "ciRunning",
  "checks",
  "checksRunning",
  "verdict",
  "mergeState",
  "reviewId",
  "reviewsRead",
  "humanReviews",
  "comments",
  "commentsFloor",
  "commentWakes",
] as const satisfies ReadonlyArray<keyof MonitorMark>;

const sameMark = (a: MonitorMark | undefined, b: MonitorMark | undefined): boolean =>
  MARK_KEYS.every((key) => JSON.stringify(a?.[key]) === JSON.stringify(b?.[key]));

/** The monitors' mark on the PR `ref` names, main or extra; `undefined` when it has none or isn't followed. */
export const markOf = (thread: Thread, ref: PrRef): MonitorMark | undefined =>
  [...(thread.boundPr === undefined ? [] : [thread.boundPr]), ...(thread.extraPrs ?? [])].find(
    (pr) => samePr(pr, ref),
  )?.seen;

/**
 * `thread` with the monitors' mark on the PR `ref` names set to `mark`: the same thread when it
 * already says that, or the thread follows no such PR, so a caller can tell there's nothing to write.
 */
export const withMonitorMark = (thread: Thread, ref: PrRef, mark: MonitorMark): Thread => {
  const marked = (pr: BoundPr): BoundPr =>
    samePr(pr, ref) && !sameMark(pr.seen, mark) ? { ...pr, seen: mark } : pr;
  const boundPr = thread.boundPr === undefined ? undefined : marked(thread.boundPr);
  const extras = thread.extraPrs?.map(marked);
  if (boundPr === thread.boundPr && (extras ?? []).every((pr, i) => pr === thread.extraPrs?.[i]))
    return thread;
  return {
    ...thread,
    ...(boundPr === undefined ? {} : { boundPr }),
    ...(extras === undefined ? {} : { extraPrs: extras }),
  };
};

/** `bound` without the monitors' mark. */
export const unmarked = (bound: BoundPr): BoundPr => {
  const { seen: _, ...rest } = bound;
  return rest;
};

const prunedPr = (pr: BoundPr): BoundPr => {
  const seen = pr.seen;
  if (seen === undefined) return pr;
  const { ci, ciRunning, head, ...review } = seen;
  const reviewing = pr.reviewMonitor === true;
  const ciOn = pr.monitor && !reviewing && ci !== undefined;
  const reviewOn = reviewing && Object.keys(review).length > 0;
  if (!ciOn && !reviewOn) return unmarked(pr);
  const kept: MonitorMark = {
    ...(head === undefined ? {} : { head }),
    ...(ciOn ? { ci, ...(ciRunning === true ? { ciRunning } : {}) } : {}),
    ...(reviewOn ? review : {}),
  };
  return sameMark(kept, seen) ? pr : { ...pr, seen: kept };
};

/**
 * `thread` with each binding's mark kept only for the monitors still on: one turned off and on
 * again starts from a baseline, not from what it saw before it stopped looking. The same thread
 * when there is nothing to take out.
 */
export const prunedMarks = (thread: Thread): Thread => {
  const boundPr = thread.boundPr === undefined ? undefined : prunedPr(thread.boundPr);
  const extras = thread.extraPrs?.map(prunedPr);
  if (boundPr === thread.boundPr && (extras ?? []).every((pr, i) => pr === thread.extraPrs?.[i]))
    return thread;
  return {
    ...thread,
    ...(boundPr === undefined ? {} : { boundPr }),
    ...(extras === undefined ? {} : { extraPrs: extras }),
  };
};

/** What the extra `ref` carries that its main binding keeps: its merge intent and dependencies. */
export const carriedFromExtra = (
  thread: Thread,
  ref: PrRef,
): Pick<BoundPr, "mergeWhenReady" | "mergeWaiting" | "dependsOn"> => {
  const extra = thread.extraPrs?.find((each) => samePr(each, ref));
  return {
    ...(extra?.mergeWhenReady === undefined ? {} : { mergeWhenReady: extra.mergeWhenReady }),
    ...(extra?.mergeWaiting === undefined ? {} : { mergeWaiting: extra.mergeWaiting }),
    ...(extra?.dependsOn === undefined ? {} : { dependsOn: extra.dependsOn }),
  };
};

/**
 * A new main binding for `ref` that keeps the watches the thread had on its last main PR: the CI
 * monitor, and the review monitor unless babysitting, which is tied to the PR it started on. A PR
 * the thread followed as an extra keeps its merge intent and dependencies (`carriedFromExtra`).
 */
export const reboundPr = (thread: Thread, ref: PrRef): BoundPr => ({
  repo: ref.repo,
  number: ref.number,
  monitor: thread.boundPr?.monitor ?? false,
  ...(thread.boundPr?.reviewMonitor === true && thread.babysit === undefined
    ? { reviewMonitor: true }
    : {}),
  ...carriedFromExtra(thread, ref),
});

/**
 * `thread` with `boundPr` as its main PR. A PR has one row: if the thread followed it as an extra,
 * that entry goes and its binding comes over whole, as `thread` has it now: its merge intent, what
 * it waits on and its dependencies are that entry's alone, whatever `boundPr` carries, so a binding
 * read before the write never puts back an intent since changed; `boundPr` sets only the rest.
 * (`normalizeThreadPrs` in the store is the backstop for writers that don't come through here.)
 */
export const bindMainPr = (thread: Thread, boundPr: BoundPr): Thread => {
  const extra = thread.extraPrs?.find((each) => samePr(each, boundPr));
  const { mergeWhenReady: _, mergeWaiting: __, dependsOn: ___, ...set } = boundPr;
  return {
    ...removeExtraPr(thread, boundPr),
    boundPr: extra === undefined ? boundPr : { ...extra, ...set },
  };
};

/**
 * The binding a writer makes main from `thread` as the write reads it: its main PR, else its
 * binding of `ref`, else a new one; never one read before the write.
 */
export const mainOrFollowed = (thread: Thread, ref: PrRef): BoundPr =>
  thread.boundPr ??
  bindingOf(thread, ref) ?? { repo: ref.repo, number: ref.number, monitor: false };

/** The refusal for a main binding the store's write kept from sticking. */
export const notBoundRefusal = (pr: PrRef) =>
  `${label(pr)} couldn't become this thread's pull request: another thread is merging it or follows it with a merge set. Follow it with add: true.`;

/** Why a write meant to make `pr` the main PR didn't: its own refusal, or the store's. */
export const mainBindRefusal = (
  result: { readonly thread: Thread; readonly refused: string | undefined },
  pr: PrRef,
): string | undefined =>
  result.refused ?? (isMainPr(result.thread, pr) ? undefined : notBoundRefusal(pr));

/**
 * `bindMainPr` for a writer that makes `boundPr` the main PR, refused while another thread follows
 * it with a merge armed (`armedElsewhereRefusal`); `threads` is every thread, as read for claims.
 */
export const bindAsMain =
  (threads: ReadonlyArray<Thread>, boundPr: BoundPr) =>
  (thread: Thread): PrEdit => {
    const refused = armedElsewhereRefusal(threads, thread.id, boundPr);
    return refused === undefined ? { thread: bindMainPr(thread, boundPr) } : { refused };
  };

export const setExtraPrMonitor = (thread: Thread, ref: PrRef, monitor: boolean): PrEdit => {
  const extras = thread.extraPrs ?? [];
  if (!extras.some((extra) => samePr(extra, ref))) {
    return { refused: `${label(ref)} isn't followed by this thread` };
  }
  return {
    thread: withExtras(
      thread,
      extras.map((extra) => (samePr(extra, ref) ? { ...extra, monitor } : extra)),
    ),
  };
};

/**
 * Swaps an extra PR with `boundPr`. The old primary stays followed as an extra with its monitors,
 * merge intent and dependencies; its mark and what its merge waited on go.
 */
export const promoteExtraPr = (thread: Thread, ref: PrRef): PrEdit => {
  const extras = thread.extraPrs ?? [];
  const promoted = extras.find((extra) => samePr(extra, ref));
  if (promoted === undefined) return { refused: `${label(ref)} isn't followed by this thread` };
  const blocked = rebindBlocker(thread, ref) ?? dependencyBlocker(thread);
  if (blocked !== undefined) return { refused: blocked };
  if (thread.babysit !== undefined) {
    return { refused: "Babysit mode is tied to the current pull request; turn it off first." };
  }
  const main = thread.boundPr;
  const demoted: ReadonlyArray<BoundPr> =
    main === undefined
      ? []
      : [
          {
            repo: main.repo,
            number: main.number,
            monitor: main.monitor,
            ...(main.reviewMonitor === true ? { reviewMonitor: true } : {}),
            ...(main.mergeWhenReady === undefined ? {} : { mergeWhenReady: main.mergeWhenReady }),
            ...(main.dependsOn === undefined ? {} : { dependsOn: main.dependsOn }),
          },
        ];
  const rest = extras.filter((extra) => !samePr(extra, ref));
  return { thread: { ...withExtras(thread, [...demoted, ...rest]), boundPr: promoted } };
};

/**
 * `thread` with `pr`'s row out of the strip: an earlier entry for it is replaced and moves last, and
 * past `MAX_HIDDEN_PRS` the oldest is forgotten. No binding changes.
 */
export const hidePr = (thread: Thread, pr: HiddenPr): Thread => ({
  ...thread,
  hiddenPrs: [...(thread.hiddenPrs ?? []).filter((hidden) => !samePr(hidden, pr)), pr].slice(
    -MAX_HIDDEN_PRS,
  ),
});

export const showHiddenPrs = (thread: Thread): Thread => {
  const { hiddenPrs, ...rest } = thread;
  void hiddenPrs;
  return rest;
};

/** `thread` with its hidden PRs brought up to `badges` (`narrowHiddenPrs`); itself when none moved. */
export const narrowThreadHiddenPrs = (thread: Thread, badges: ReadonlyArray<PrStatus>): Thread => {
  const hiddenPrs =
    thread.hiddenPrs === undefined ? undefined : narrowHiddenPrs(thread.hiddenPrs, badges);
  return hiddenPrs === undefined ? thread : { ...thread, hiddenPrs };
};

/**
 * Runs `edit` on the thread as the store's update transaction reads it, so two edits in flight can't
 * overwrite each other and a refusal is judged on the row that would be written, not on an earlier
 * read. A refused edit writes the thread back unchanged.
 */
export const applyPrEdit = <E, R>(
  updateThread: (threadId: ThreadId, f: (thread: Thread) => Thread) => Effect.Effect<Thread, E, R>,
  threadId: ThreadId,
  edit: (thread: Thread) => PrEdit,
): Effect.Effect<{ readonly thread: Thread; readonly refused: string | undefined }, E, R> =>
  Effect.suspend(() => {
    let refused: string | undefined;
    return updateThread(threadId, (current) => {
      const result = edit(current);
      refused = result.refused;
      return result.thread ?? current;
    }).pipe(Effect.map((thread) => ({ thread, refused })));
  });

/** Changes the main PR's fields from the row being written; refused when the thread has none. */
export const editMainPr =
  (change: (boundPr: BoundPr) => BoundPr) =>
  (thread: Thread): PrEdit =>
    thread.boundPr === undefined
      ? { refused: "no pull request is bound to this thread" }
      : { thread: { ...thread, boundPr: change(thread.boundPr) } };

/**
 * Why `threadId` can't bind `pr` as its main PR: another thread, not archived, follows it beside its
 * own main PR with a merge set, which a main binding here would claim from it before any launch
 * reservation exists. Another thread's armed main PR is the reservation's to guard, as before.
 */
export const armedElsewhereRefusal = (
  threads: ReadonlyArray<Thread>,
  threadId: string,
  pr: PrRef,
): string | undefined => {
  const armed = armedFollowerOf(threads, threadId, pr);
  return armed === undefined
    ? undefined
    : `${pr.repo}#${pr.number} is set to merge from “${armed.title}” [thread ${armed.id}], so this thread can't bind it as its own; follow it with add: true.`;
};

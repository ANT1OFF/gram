import {
  claimsPr,
  IDLE_HOLD_FLAG_MIN,
  mergeStateAllowsMerge,
  requiredChecksGreen,
  UNARMED_READY_FLAG_MIN,
  type FeatureLedgerEntry,
  type PrStatus,
  type Thread,
  type WorkerPr,
} from "@gram/contracts";
import { repoFromPrUrl } from "@gram/git";
import { branchPrOf } from "../git/completion.ts";
import { bindingOf, isMainPr } from "../git/extra-prs.ts";
import type { WorkerFacts } from "./ledger.ts";

/** The key a worker's PR is remembered by while it sits green and unarmed. */
export const mergeGapKey = (
  threadId: string,
  pr: { readonly repo: string; readonly number: number },
): string => `${threadId} ${pr.repo.toLowerCase()}#${pr.number}`;

const openGreenAndMergeable = (badge: PrStatus): boolean =>
  badge.state === "OPEN" &&
  badge.stale === undefined &&
  !badge.isDraft &&
  requiredChecksGreen(badge) &&
  mergeStateAllowsMerge(badge.mergeState);

/**
 * The worker's PRs (`mergeGapKey`) that are ready to merge with no merge intent anywhere and no
 * other thread claiming them (`claimsPr`): nothing will merge them, and nothing records why not.
 * A PR it only follows counts when it is from one of its branches or opened by whoever opened the
 * PR it works on; someone else's, which it merely watches, is not its to arm.
 */
export const unarmedReadyKeys = (
  facts: Pick<WorkerFacts, "thread" | "git" | "badge" | "extraBadges">,
  threads: ReadonlyArray<Thread> = [],
): ReadonlyArray<string> => {
  const { thread } = facts;
  if (thread.parked) return [];
  const branchPr = branchPrOf(thread, facts.git);
  const branches = new Set(
    [
      facts.git?.branch,
      thread.checkout.branch,
      ...(thread.extraCheckouts ?? []).map((each) => each.branch),
    ].filter((branch) => branch !== undefined),
  );
  const ownAuthor = (facts.badge ?? branchPr)?.author;
  const keys = new Set<string>();
  for (const badge of [facts.badge, branchPr, ...facts.extraBadges]) {
    if (badge === undefined || !openGreenAndMergeable(badge)) continue;
    const repo = repoFromPrUrl(badge.url);
    if (repo === undefined) continue;
    const pr = { repo, number: badge.number };
    const ours =
      isMainPr(thread, pr) ||
      badge === branchPr ||
      (badge.headRef !== undefined && branches.has(badge.headRef)) ||
      (ownAuthor !== undefined && badge.author === ownAuthor);
    const claimed = threads.some(
      (other) => other.id !== thread.id && !other.parked && claimsPr(other, pr),
    );
    if (ours && !claimed && bindingOf(thread, pr)?.mergeWhenReady === undefined)
      keys.add(mergeGapKey(thread.id, pr));
  }
  return [...keys];
};

/**
 * `since` brought up to `ready`: a key newly ready starts at `now`, one no longer ready goes, and
 * one still ready keeps when it started.
 */
export const trackUnarmedReady = (
  since: Map<string, number>,
  ready: ReadonlySet<string>,
  now: number,
  scope: (key: string) => boolean,
): void => {
  for (const key of since.keys()) if (scope(key) && !ready.has(key)) since.delete(key);
  for (const key of ready) if (!since.has(key)) since.set(key, now);
};

const minutesSince = (now: number, at: number) => Math.max(0, Math.floor((now - at) / 60_000));

/**
 * `row` with how long its hold has stood and whether nothing is set to end it, and how long it has
 * sat ready with nothing set to merge or hold it, once that is `UNARMED_READY_FLAG_MIN`.
 */
export const withMergeGaps = (
  facts: Pick<WorkerFacts, "thread" | "status" | "wakes" | "now" | "readySince">,
  row: WorkerPr,
): WorkerPr => {
  const now = facts.now;
  if (now === undefined) return row;
  const live = !facts.thread.parked && row.state === "open";
  const since = live ? facts.readySince?.get(mergeGapKey(facts.thread.id, row)) : undefined;
  const readyMin =
    since === undefined || row.mergeWhenReady !== undefined ? undefined : minutesSince(now, since);
  const intent = bindingOf(facts.thread, row)?.mergeWhenReady;
  const heldMin =
    intent?.hold === undefined ? undefined : minutesSince(now, intent.heldAt ?? intent.setAt);
  const idle =
    live &&
    heldMin !== undefined &&
    heldMin >= IDLE_HOLD_FLAG_MIN &&
    intent?.holdWaitsOn === "agent" &&
    facts.status !== "running" &&
    facts.status !== "starting" &&
    (facts.wakes ?? []).length === 0;
  return {
    ...row,
    ...(heldMin === undefined || row.mergeWhenReady === undefined
      ? {}
      : {
          mergeWhenReady: {
            ...row.mergeWhenReady,
            heldMin,
            ...(idle ? { holdIdle: true as const } : {}),
          },
        }),
    ...(readyMin === undefined || readyMin < UNARMED_READY_FLAG_MIN
      ? {}
      : { unarmedReadyMin: readyMin }),
  };
};

/** A merge nobody decided, as the ledger flags it. */
export interface MergeGap {
  readonly threadId: string;
  readonly worker: string;
  readonly pr: WorkerPr;
  readonly kind: "unarmed" | "idleHold";
  readonly minutes: number;
}

/**
 * The open PRs of live workers the ledger flags: green and mergeable with nothing set to merge or
 * hold them, or held for an agent with nothing set to end the hold.
 */
export const mergeGapsOf = (features: ReadonlyArray<FeatureLedgerEntry>): ReadonlyArray<MergeGap> =>
  features.flatMap((feature) =>
    feature.workers.flatMap((worker) =>
      worker.state === "archived"
        ? []
        : [
            worker.pr,
            ...(worker.morePrs ?? []),
            ...(worker.alsoIn ?? []).flatMap((repo) => [repo.pr, ...(repo.morePrs ?? [])]),
          ].flatMap((pr): ReadonlyArray<MergeGap> => {
            if (pr === undefined || pr.state !== "open") return [];
            const at = { threadId: worker.threadId, worker: worker.title, pr };
            if (pr.unarmedReadyMin !== undefined)
              return [{ ...at, kind: "unarmed", minutes: pr.unarmedReadyMin }];
            return pr.mergeWhenReady?.holdIdle === true
              ? [{ ...at, kind: "idleHold", minutes: pr.mergeWhenReady.heldMin ?? 0 }]
              : [];
          }),
    ),
  );

/**
 * When the next of `threads`' merge gaps reaches its threshold, after `now`: a PR ready since
 * `readySince` at `UNARMED_READY_FLAG_MIN`, a hold waiting on an agent at `IDLE_HOLD_FLAG_MIN`.
 */
export const nextMergeGapDue = (
  threads: ReadonlyArray<Thread>,
  readySince: ReadonlyMap<string, number>,
  now: number,
): number | undefined => {
  const ids = new Set<string>(threads.map((thread) => thread.id));
  const holds = threads.flatMap((thread) =>
    [thread.boundPr, ...(thread.extraPrs ?? [])].flatMap((bound) => {
      const intent = bound?.mergeWhenReady;
      return intent?.hold === undefined || intent.holdWaitsOn !== "agent"
        ? []
        : [(intent.heldAt ?? intent.setAt) + IDLE_HOLD_FLAG_MIN * 60_000];
    }),
  );
  const ready = [...readySince]
    .filter(([key]) => ids.has(key.split(" ")[0]!))
    .map(([, since]) => since + UNARMED_READY_FLAG_MIN * 60_000);
  const due = [...holds, ...ready].filter((at) => at > now);
  return due.length === 0 ? undefined : Math.min(...due);
};

const MERGE_GAPS_NAMED = 8;

const named = (list: ReadonlyArray<MergeGap>) =>
  list
    .slice(0, MERGE_GAPS_NAMED)
    .map(
      ({ pr, threadId, minutes }) => `${pr.repo}#${pr.number} [thread ${threadId}] ${minutes} min`,
    )
    .join("; ") +
  (list.length > MERGE_GAPS_NAMED ? `; and ${list.length - MERGE_GAPS_NAMED} more` : "");

/**
 * The digest's notes on merges nobody decided: workers' PRs flagged green and mergeable with
 * nothing set to merge or hold them, and holds waiting on an agent with nothing set to end them.
 */
export const mergeGapNotes = (
  features: ReadonlyArray<FeatureLedgerEntry>,
): ReadonlyArray<string> => {
  const gaps = mergeGapsOf(features);
  const unarmed = gaps.filter((gap) => gap.kind === "unarmed");
  const idle = gaps.filter((gap) => gap.kind === "idleHold");
  return [
    ...(unarmed.length === 0
      ? []
      : [
          `Green and mergeable, but nothing will merge them and no hold says why: ${named(unarmed)}. Arm each with merge_when_ready, or hold it with the reason.`,
        ]),
    ...(idle.length === 0
      ? []
      : [
          `Held for an agent, with no worker at it and no wake set: ${named(idle)}. Start what it waits on, set a wake, or release the hold.`,
        ]),
  ];
};

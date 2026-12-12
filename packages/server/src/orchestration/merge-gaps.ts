import {
  IDLE_HOLD_FLAG_MIN,
  mergeStateAllowsMerge,
  requiredChecksGreen,
  UNARMED_READY_FLAG_MIN,
  type FeatureLedgerEntry,
  type PrStatus,
  type WorkerPr,
} from "@gram/contracts";
import { repoFromPrUrl } from "@gram/git";
import { branchPrOf } from "../git/completion.ts";
import { bindingOf } from "../git/extra-prs.ts";
import type { WorkerFacts } from "./ledger.ts";

/** The key a worker's PR is remembered by while it sits green and unarmed. */
export const mergeGapKey = (
  threadId: string,
  pr: { readonly repo: string; readonly number: number },
): string => `${threadId} ${pr.repo.toLowerCase()}#${pr.number}`;

const openGreenAndMergeable = (badge: PrStatus): boolean =>
  badge.state === "OPEN" &&
  !badge.isDraft &&
  requiredChecksGreen(badge) &&
  mergeStateAllowsMerge(badge.mergeState);

/**
 * The worker's PRs (`mergeGapKey`) that are ready to merge with no merge intent on their binding:
 * nothing will merge them, and nothing records why not.
 */
export const unarmedReadyKeys = (
  facts: Pick<WorkerFacts, "thread" | "git" | "badge" | "extraBadges">,
): ReadonlyArray<string> => {
  const { thread } = facts;
  if (thread.parked) return [];
  const badges = [facts.badge, branchPrOf(thread, facts.git), ...facts.extraBadges];
  const keys = new Set<string>();
  for (const badge of badges) {
    if (badge === undefined || !openGreenAndMergeable(badge)) continue;
    const repo = repoFromPrUrl(badge.url);
    if (repo === undefined) continue;
    const pr = { repo, number: badge.number };
    if (bindingOf(thread, pr)?.mergeWhenReady === undefined) keys.add(mergeGapKey(thread.id, pr));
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
  const since = facts.readySince?.get(mergeGapKey(facts.thread.id, row));
  const readyMin =
    since === undefined || row.mergeWhenReady !== undefined ? undefined : minutesSince(now, since);
  const intent = bindingOf(facts.thread, row)?.mergeWhenReady;
  const heldMin =
    intent?.hold === undefined ? undefined : minutesSince(now, intent.heldAt ?? intent.setAt);
  const idle =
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

const MERGE_GAPS_NAMED = 8;

/**
 * The digest's notes on merges nobody decided: workers' PRs flagged green and mergeable with
 * nothing set to merge or hold them, and holds waiting on an agent with nothing set to end them.
 */
export const mergeGapNotes = (
  features: ReadonlyArray<FeatureLedgerEntry>,
): ReadonlyArray<string> => {
  const rows = features.flatMap((feature) =>
    feature.workers.flatMap((worker) =>
      [
        worker.pr,
        ...(worker.morePrs ?? []),
        ...(worker.alsoIn ?? []).flatMap((repo) => [repo.pr, ...(repo.morePrs ?? [])]),
      ].flatMap((pr) => (pr === undefined ? [] : [{ pr, threadId: worker.threadId }])),
    ),
  );
  const named = (list: typeof rows, detail: (pr: WorkerPr) => string) =>
    list
      .slice(0, MERGE_GAPS_NAMED)
      .map(({ pr, threadId }) => `${pr.repo}#${pr.number} [thread ${threadId}] ${detail(pr)}`)
      .join("; ") +
    (list.length > MERGE_GAPS_NAMED ? `; and ${list.length - MERGE_GAPS_NAMED} more` : "");
  const unarmed = rows.filter(({ pr }) => pr.unarmedReadyMin !== undefined);
  const idle = rows.filter(({ pr }) => pr.mergeWhenReady?.holdIdle === true);
  return [
    ...(unarmed.length === 0
      ? []
      : [
          `Green and mergeable, but nothing will merge them and no hold says why: ${named(unarmed, (pr) => `${pr.unarmedReadyMin} min`)}. Arm each with merge_when_ready, or hold it with the reason.`,
        ]),
    ...(idle.length === 0
      ? []
      : [
          `Held for an agent, with no worker at it and no wake set: ${named(idle, (pr) => `${pr.mergeWhenReady?.heldMin} min`)}. Start what it waits on, set a wake, or release the hold.`,
        ]),
  ];
};

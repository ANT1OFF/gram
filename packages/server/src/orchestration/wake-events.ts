import {
  isSpendCap,
  type ChecksRollup,
  type PauseReason,
  type PendingRequest,
  type WorkerError,
  type WorkerReportState,
} from "@gram/contracts";

/** How long a worker's request waits on the user before its orchestrator hears of it. */
export const REQUEST_PENDING_WAKE_MS = 600_000;
/** How long a worker's question waits before its orchestrator, which may answer it, hears of it. */
export const QUESTION_WAKE_MS = 60_000;

/**
 * How long a request of `kind` waits before it is a wake reason. A question is the orchestrator's
 * to answer (`answer_worker`) at every level of autonomy, so it hears within a minute, which still
 * leaves the user the first go at it; everything else is the user's alone and keeps the ten minutes.
 */
export const requestWakeMs = (kind: string): number =>
  kind === "question" ? QUESTION_WAKE_MS : REQUEST_PENDING_WAKE_MS;

/**
 * The kind a worker's pending request is listed and woken under: an agent's form
 * (`QuestionRequest.personOnly`) as `form`, which only the person answers, so the ledger and its
 * wakes never offer it to `answer_worker` and it waits as long as the user's other requests.
 */
export const pendingKind = (request: PendingRequest): string =>
  request.kind === "question" && request.personOnly === true ? "form" : request.kind;

/** A PR badge reduced to what a wake turns on. */
export interface PrMark {
  /** The PR's number, so a worker moving to another PR reads as that one opening. */
  readonly number?: number | undefined;
  readonly state: "open" | "merged" | "closed";
  readonly checks: ChecksRollup;
  readonly verdictOnHead?: "approved" | "changesRequested" | undefined;
  readonly mergeState?: string | undefined;
}

/** Something the service saw happen to a worker, or to the workspace. `worker` is the thread's title. */
export type WakeEvent =
  | { readonly type: "turnEnded"; readonly worker: string; readonly queueEmpty: boolean }
  | { readonly type: "report"; readonly worker: string; readonly state: WorkerReportState }
  | { readonly type: "completed"; readonly worker: string }
  | {
      readonly type: "workerRemoved";
      readonly worker: string;
      readonly action: "closed" | "detached" | "moved";
      readonly parked: boolean;
    }
  | {
      readonly type: "requestPending";
      readonly worker: string;
      /** `approval`, `question`, `plan` or `form` (`pendingKind`). */
      readonly kind: string;
      readonly pendingMs: number;
    }
  | {
      readonly type: "workerError";
      readonly worker: string;
      /** How it failed (`Thread.lastError`); absent when the thread recorded nothing. */
      readonly error?: WorkerError | undefined;
    }
  | {
      readonly type: "pr";
      readonly worker: string;
      readonly previous: PrMark | undefined;
      readonly current: PrMark | undefined;
    }
  | {
      readonly type: "overlap";
      readonly worker: string;
      readonly other: string;
      /** The paths they share, sorted. */
      readonly files?: ReadonlyArray<string> | undefined;
    }
  | { readonly type: "worktreeMissing"; readonly worker: string }
  | {
      readonly type: "archivedAtWork";
      readonly worker: string;
      readonly what: "runs" | "asks";
    }
  | {
      readonly type: "dependencyDrags";
      readonly worker: string;
      /** `owner/repo#N` of the PR the worker's depends on. */
      readonly dependency: string;
      /** What drags, in the ledger's words. */
      readonly why: string;
    }
  | {
      readonly type: "mergeGap";
      readonly worker: string;
      /** `owner/repo#N`. */
      readonly pr: string;
      readonly kind: "unarmed" | "idleHold";
      readonly minutes: number;
    }
  | { readonly type: "paused"; readonly reason: PauseReason };

const flatten = (text: string): string =>
  text.replaceAll(/\s+/g, " ").trim().replaceAll("<", "‹").replaceAll(">", "›");

/** A thread's title as a wake reason quotes it: one line, clipped. */
export const titleLabel = (title: string): string => {
  const flat = flatten(title);
  return `"${flat.length <= 60 ? flat : `${flat.slice(0, 60)}…`}"`;
};

const prReason = (
  previous: PrMark | undefined,
  current: PrMark | undefined,
): string | undefined => {
  if (current === undefined) return undefined;
  const pr = current.number === undefined ? "pull request" : `pull request #${current.number}`;
  const another =
    previous !== undefined && current.number !== undefined && previous.number !== current.number;
  if (previous === undefined || another || current.state !== previous.state) {
    if (current.state === "merged") return `${pr} merged`;
    if (current.state === "closed") return `${pr} closed`;
    return previous === undefined || another ? `${pr} opened` : `${pr} reopened`;
  }
  if (current.state !== "open") return undefined;
  if (current.mergeState === "DIRTY" && previous.mergeState !== "DIRTY")
    return "verified git conflict with base; worker must resolve it";
  if (current.verdictOnHead !== undefined && current.verdictOnHead !== previous.verdictOnHead) {
    return current.verdictOnHead === "approved"
      ? "review approved the head commit"
      : "review requested changes on the head commit";
  }
  if (previous.checks === "pending" && current.checks !== "pending") {
    return current.checks === "failing" ? "checks failed" : "checks passed";
  }
  return undefined;
};

/**
 * The reason an observation wakes the orchestrator, as `OrchestrationDigest.reasons` words it, or
 * `undefined` when it doesn't: a turn ending with input still queued, a request pending
 * no longer than `requestWakeMs`, and a PR badge that moved in no way the orchestrator acts on. Status flips,
 * streaming, queue changes and a worker's review rounds are not events at all.
 */
export const wakeWorthy = (event: WakeEvent): string | undefined => {
  switch (event.type) {
    case "turnEnded":
      return event.queueEmpty ? `${titleLabel(event.worker)} finished a turn` : undefined;
    case "report":
      return `${titleLabel(event.worker)} reported ${event.state}`;
    case "completed":
      return `${titleLabel(event.worker)} was marked completed`;
    case "workerRemoved":
      return event.parked ? undefined : `a worker was ${event.action}`;
    case "requestPending": {
      if (event.pendingMs <= requestWakeMs(event.kind)) return undefined;
      const minutes = Math.floor(event.pendingMs / 60_000);
      return event.kind === "question"
        ? `${titleLabel(event.worker)} has had a question open for ${minutes} min; answer_worker can answer it`
        : `${titleLabel(event.worker)} has waited ${minutes} min on the user (${event.kind.replaceAll(/[^a-z]/gi, "")})`;
    }
    case "workerError": {
      if (event.error === undefined) return `${titleLabel(event.worker)} is in error`;
      if (isSpendCap(event.error))
        return `${titleLabel(event.worker)} is paused at its spend cap: "${flatten(event.error.text)}"; only a person raising the cap moves it`;
      if (event.error.refused === true)
        return `${titleLabel(event.worker)} was refused by its provider's safety policy: "${flatten(event.error.text)}"; its session still takes messages, but the same request sent again is refused again: give the task to a worker on another agent, or ask the user`;
      const status =
        event.error.httpStatus === undefined ? "" : ` (HTTP ${event.error.httpStatus})`;
      return `${titleLabel(event.worker)} is in error, ${event.error.kind}${status}: "${flatten(event.error.text)}"`;
    }
    case "pr": {
      const reason = prReason(event.previous, event.current);
      return reason === undefined ? undefined : `${titleLabel(event.worker)}: ${reason}`;
    }
    case "overlap":
      return undefined;
    case "worktreeMissing":
      return `${titleLabel(event.worker)} lost its worktree, deleted outside Gram`;
    case "archivedAtWork":
      return `${titleLabel(event.worker)} is archived, but at work: ${event.what === "runs" ? "its session runs" : "it waits on the user"}`;
    case "dependencyDrags":
      return `${titleLabel(event.worker)}: ${flatten(event.dependency)}, which its PR depends on, drags on (${flatten(event.why)}); stacking on its branch may beat waiting`;
    case "mergeGap":
      return event.kind === "unarmed"
        ? `${titleLabel(event.worker)}: ${flatten(event.pr)} has been green and mergeable ${event.minutes} min, neither armed nor held`
        : `${titleLabel(event.worker)}: ${flatten(event.pr)} has been held for an agent ${event.minutes} min, with no worker at it and no wake set`;
    case "paused":
      return `orchestration paused (${event.reason})`;
  }
};

/** The most of one `Woken by:` entry `serializeDigest` keeps; the rest is clipped. */
export const WAKE_ENTRY_MAX = 200;

/** A wake reason as the service keeps it until a digest carries it. */
export interface PendingReason {
  /** `wakeWorthy`'s words, or the service's own. */
  readonly reason: string;
  /** `WakeEvent.worker`, for a reason about one worker. */
  readonly worker?: string | undefined;
  readonly type?: WakeEvent["type"] | undefined;
}

/**
 * `Woken by:` as the orchestrator reads it: one entry per worker, its reasons after its name in the
 * order they came (`"Mail": reported progress; finished a turn`), and no "was marked completed"
 * beside the "pull request merged" that marked it. A reason about no one stands alone.
 */
export const coalesceReasons = (pending: ReadonlyArray<PendingReason>): ReadonlyArray<string> => {
  const merged = new Set(
    pending
      .filter((each) => each.type === "pr" && /: pull request (#\d+ )?merged$/.test(each.reason))
      .map((each) => each.worker),
  );
  const kept = pending.filter(
    (each) => !(each.type === "completed" && each.worker !== undefined && merged.has(each.worker)),
  );
  const byWorker = new Map<string, Array<string>>();
  const order: Array<{ readonly worker?: string; readonly reason?: string }> = [];
  for (const each of kept) {
    if (each.worker === undefined) {
      order.push({ reason: each.reason });
      continue;
    }
    const said = byWorker.get(each.worker);
    if (said === undefined) {
      byWorker.set(each.worker, [each.reason]);
      order.push({ worker: each.worker });
    } else said.push(each.reason);
  }
  return order.flatMap(({ worker, reason }) => {
    if (worker === undefined) return [reason!];
    const said = byWorker.get(worker)!;
    if (said.length === 1) return said;
    const name = titleLabel(worker);
    const rest = said.map((each) =>
      each.startsWith(name) ? each.slice(name.length).replace(/^:? /, "") : each,
    );
    const entries: Array<string> = [];
    let entry = `${name}:`;
    for (const each of rest) {
      const longer = `${entry}${entry.endsWith(":") ? " " : "; "}${each}`;
      if (longer.length > WAKE_ENTRY_MAX && !entry.endsWith(":")) {
        entries.push(entry);
        entry = `${name}: ${each}`;
      } else entry = longer;
    }
    entries.push(entry);
    return entries;
  });
};

/**
 * Wake events whose cause a ledger diff may not show, so the service wakes on them even when
 * `digestDiff` alone says `worthWaking: false`: a request that has merely grown old and a pause
 * change no worker's state, and an archived worker may rest again before the digest is made. A live worker removed before the snapshot knew it was live still
 * needs attention, even if it was spawned or unparked since that snapshot.
 */
export const wakesWithoutDiff = (event: WakeEvent): boolean =>
  event.type === "requestPending" ||
  event.type === "archivedAtWork" ||
  event.type === "dependencyDrags" ||
  event.type === "mergeGap" ||
  event.type === "paused" ||
  (event.type === "workerRemoved" && !event.parked);

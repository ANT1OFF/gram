import type { PlanItem, PlanItemStatus } from "@gram/contracts";

import { type Json, record, text } from "./json.ts";

/**
 * Every limit on what the ACP harness takes from an agent's display updates (plans, notices and
 * usage), in one place: past one, an update is cut down or dropped, with a log line. A period runs
 * from one turn's start to the next.
 */
export const ACP_LIMITS = {
  /** Plans the session keeps at once (`plan_update` ids, and the one `plan`). */
  plans: 16,
  /** Plan entries read from one plan, and items shown across all of them. */
  planItems: 100,
  /** Lines of a Markdown plan read for its checklist. */
  markdownLines: 2_000,
  /** A plan item's text, and a plan's id. */
  text: 500,
  /** Plan events shown in a period. */
  planEvents: 50,
  /** Notices shown in a period. */
  notices: 10,
  /** A notice's text. */
  notice: 1_000,
  /** The largest session price read, in US dollars. */
  costUsd: 1_000_000,
  /** Distinct drops logged per session. */
  loggedDrops: 64,
  /** An update kind's name in a log line. */
  kind: 64,
} as const;

export type AcpLimits = { readonly [K in keyof typeof ACP_LIMITS]: number };

export const clip = (value: string, max: number): string =>
  value.length > max ? value.slice(0, max) : value;

/** A whole, non-negative count no larger than a safe integer, or `undefined`. */
export const wholeCount = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

/** A session price in US dollars from `usage_update`'s `cost`, or why it isn't one. */
export const costUsdOf = (
  cost: unknown,
  limits: AcpLimits = ACP_LIMITS,
): { readonly usd: number } | { readonly dropped: string } => {
  const body = record(cost);
  const amount = body["amount"];
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0)
    return { dropped: "its cost has no amount Gram can read" };
  if (amount > limits.costUsd) return { dropped: "its cost is past what Gram reads" };
  if (text(body["currency"])?.toUpperCase() !== "USD")
    return { dropped: "its cost isn't in US dollars" };
  return { usd: amount };
};

const PLAN_STATUS: ReadonlyMap<string, PlanItemStatus> = new Map([
  ["pending", "pending"],
  ["in_progress", "inProgress"],
  ["completed", "completed"],
]);

/** A plan's entries as plan items: at most `planItems` read, each cut to `text`. */
export const planItemsOf = (
  entries: ReadonlyArray<unknown>,
  limits: AcpLimits = ACP_LIMITS,
): ReadonlyArray<PlanItem> =>
  entries.slice(0, limits.planItems).flatMap((each): Array<PlanItem> => {
    const entry: Json = record(each);
    const content = text(entry["content"])?.trim();
    const status = PLAN_STATUS.get(text(entry["status"]) ?? "");
    return content === undefined || content === "" || status === undefined
      ? []
      : [{ content: clip(content, limits.text), status }];
  });

const CHECKLIST_LINE = /^\s*[-*+]\s+\[([ xX])\]\s+(.+?)\s*$/;

/** A Markdown plan's checklist (`- [ ]`, `- [x]`) as plan items, within the same bounds. */
export const checklistOf = (
  markdown: string,
  limits: AcpLimits = ACP_LIMITS,
): ReadonlyArray<PlanItem> =>
  markdown
    .split("\n", limits.markdownLines)
    .flatMap((line): Array<PlanItem> => {
      const match = CHECKLIST_LINE.exec(line);
      if (match === null) return [];
      return [
        {
          content: clip(match[2]!, limits.text),
          status: match[1] === " " ? "pending" : "completed",
        },
      ];
    })
    .slice(0, limits.planItems);

/** How many of a kind of event a period has shown, against its limit. */
export interface Budget {
  /** Takes one; `false` once the period's are spent. */
  take(): boolean;
  /** A new period starts. */
  reset(): void;
}

export const budget = (limit: number): Budget => {
  let spent = 0;
  return {
    take: () => {
      if (spent >= limit) return false;
      spent += 1;
      return true;
    },
    reset: () => {
      spent = 0;
    },
  };
};

/** Logs each distinct drop once, at most `loggedDrops` of them, naming its kind cut to `kind`. */
export const dropLog = (
  log: ((message: string) => void) | undefined,
  limits: AcpLimits = ACP_LIMITS,
) => {
  const logged = new Set<string>();
  return (kind: string, why: string) => {
    const named = clip(kind === "" ? "untyped" : kind, limits.kind);
    const key = `${named}\u0000${why}`;
    if (logged.has(key) || logged.size >= limits.loggedDrops) return;
    logged.add(key);
    log?.(`dropped a ${named} update: ${why}`);
  };
};

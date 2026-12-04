import type { PlanItem, PlanItemStatus } from "@gram/contracts";

import { type Json, record, text } from "./json.ts";

/**
 * Every limit on what the ACP harness takes from an agent, in one place. `frameChars` holds at the
 * transport, before a message is parsed (`connection.ts`); the rest hold for its display updates
 * (plans and notices) before they are read (`mapper.ts`). Past one, an update is cut down or
 * dropped with a log line, and a frame past `frameChars` ends the agent. A period runs from one
 * turn's start to the next.
 */
export const ACP_LIMITS = {
  /**
   * One message from the agent, in characters, before it is parsed: a backstop against a runaway
   * frame, far past any real message (a saved session's replay can carry a whole tool result), and
   * well under the longest string the runtime can hold. What Gram keeps of a message is bounded
   * apart from it (`clip`).
   */
  frameChars: 128 * 1024 * 1024,
  /** Plan entries read from a plan, and items shown. */
  planItems: 100,
  /** A plan item's text. */
  text: 500,
  /** Plans read and shown in a period; the latest past it shows when the period ends. */
  planEvents: 50,
  /** Notices shown in a period. */
  notices: 10,
  /** A notice's text, before Gram names the agent around it. */
  notice: 1_000,
  /** Times a turn puts the agent back in the thread's mode before Gram stops the turn. */
  modeCorrections: 5,
  /** How long Gram waits on the agent to take a correction before it goes on without it, in ms. */
  modeCorrectionMs: 10_000,
  /** The largest cumulative session price read from `usage_update`, in US dollars. */
  costUsd: 1_000_000,
  /** Distinct drops logged per session. */
  loggedDrops: 64,
  /** An update kind's name in a log line. */
  kind: 64,
} as const;

export type AcpLimits = { readonly [K in keyof typeof ACP_LIMITS]: number };

/**
 * `value` cut to `max`, as a string of its own: a slice, or a string read from a parsed message,
 * shares the memory of the whole message it came from, so whatever Gram keeps of an agent's message
 * is copied out of it.
 */
export const clip = (value: string, max: number): string => {
  const copy: unknown = JSON.parse(
    JSON.stringify(value.length > max ? value.slice(0, max) : value),
  );
  return typeof copy === "string" ? copy : "";
};

/**
 * `usage_update`'s `cost` as US dollars, or why Gram doesn't read it: an amount past `costUsd`, not
 * a finite amount of zero or more, or another currency.
 */
export const costUsdOf = (
  cost: unknown,
  limits: AcpLimits = ACP_LIMITS,
): { readonly usd: number } | { readonly dropped: string } => {
  const body = record(cost);
  const amount = body["amount"];
  if (
    typeof amount !== "number" ||
    !Number.isFinite(amount) ||
    amount < 0 ||
    amount > limits.costUsd
  )
    return { dropped: "its cost has no amount Gram reads" };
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
    const raw = text(entry["content"]);
    const content = raw === undefined ? undefined : clip(raw, limits.text * 2).trim();
    const status = PLAN_STATUS.get(text(entry["status"]) ?? "");
    return content === undefined || content === "" || status === undefined
      ? []
      : [{ content: clip(content, limits.text), status }];
  });

/** How many of a kind of event a period has shown, against its limit. */
export interface Budget {
  /** Whether one is left, without taking it. */
  left(): boolean;
  /** Takes one; `false` once the period's are spent. */
  take(): boolean;
  /** A new period starts. */
  reset(): void;
}

export const budget = (limit: number): Budget => {
  let spent = 0;
  return {
    left: () => spent < limit,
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

const NOT_SHOWN =
  // oxlint-disable-next-line no-control-regex -- control characters are what it takes out of a notice
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb"\u00ab\u00bb\u201c-\u201f\u2e42\u300c-\u300f\u301d-\u301f\uff02]/g;

/**
 * Agent text cut to `max` and made safe to quote: double quote marks, control, format and direction
 * characters are taken out and its whitespace folded, so it can't close the quote, leave its line
 * or move text around it.
 */
export const quotable = (said: string, max: number): string =>
  clip(
    said
      .slice(0, max * 2)
      .replace(NOT_SHOWN, " ")
      .replace(/\s+/g, " ")
      .trim(),
    max,
  );

/**
 * An agent's notice as the thread shows it: plainly the agent's, quoted on one line under its name,
 * so it can't pass for one of Gram's own, and never at error level, which Gram keeps for its own.
 * Double quote marks, control, format and direction characters are taken out of what it says, so
 * nothing in it can close the quote or move text out of it.
 */
export const agentNotice = (
  agentName: string,
  title: string,
  detail: string | undefined,
  severity: string,
  limits: AcpLimits = ACP_LIMITS,
): { readonly level: "info" | "warning"; readonly message: string } => {
  const said = [title, detail]
    .flatMap((part) => (part === undefined ? [] : [part.slice(0, limits.notice)]))
    .join(": ")
    .replace(NOT_SHOWN, " ")
    .replace(/\s+/g, " ")
    .trim();
  return {
    level: severity === "warning" || severity === "error" ? "warning" : "info",
    message: `${agentName} says: “${clip(said, limits.notice)}”`,
  };
};

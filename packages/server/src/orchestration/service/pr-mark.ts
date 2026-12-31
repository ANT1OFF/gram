import { type PrStatus, requiredChecksOf } from "@gram/contracts";
import type { PrMark } from "../rules.ts";

export const prMarkOf = (badge: PrStatus | undefined): PrMark | undefined => {
  if (badge === undefined) return undefined;
  const verdict = badge.review?.verdictOnHead;
  return {
    number: badge.number,
    state: badge.state === "MERGED" ? "merged" : badge.state === "CLOSED" ? "closed" : "open",
    checks: requiredChecksOf(badge),
    ...(verdict === undefined ? {} : { verdictOnHead: verdict }),
    ...(badge.mergeState === undefined ? {} : { mergeState: badge.mergeState }),
  };
};

/**
 * `mark` as it is kept for the next one to be read against: GitHub works a merge state out again
 * after every push to the base, so a conflict stands until it says otherwise, and is news once.
 */
export const keptPrMark = (
  before: PrMark | undefined,
  mark: PrMark | undefined,
): PrMark | undefined =>
  mark !== undefined &&
  mark.state === "open" &&
  before?.mergeState === "DIRTY" &&
  before.number === mark.number &&
  (mark.mergeState === undefined || mark.mergeState === "UNKNOWN")
    ? { ...mark, mergeState: "DIRTY" }
    : mark;

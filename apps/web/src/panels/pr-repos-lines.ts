import type { BabysitState, WorkerPr } from "@gram/contracts";

import {
  mergeWaitsOn,
  prMarksOf,
  prRefText,
  type MarkGroup,
  type PrMark,
} from "@/components/pr-marks-model";
import { babysitBadgeLabel } from "@/panels/review/babysit-model";

import { localCheckText, type RepoPr } from "./pr-repos-model";

/** One line of a repository's PR section: what it is, its glyph, and its words. */
export interface SectionLine {
  readonly key: "checks" | "review" | "local" | "merge" | "watching";
  readonly label: string;
  /** The PR vocabulary's mark for its glyph, else one of the line's own. */
  readonly mark:
    | { readonly group: MarkGroup; readonly mark: PrMark }
    | { readonly own: "running" | "passed" | "failed" | "watching" };
  readonly value: string;
  /** The quieter words after it. */
  readonly more: string | undefined;
}

const CHECKS_VALUE: Record<string, string> = {
  pending: "Running",
  passing: "Passing",
  failing: "Failing",
  fixing: "Failing, its worker is fixing them",
  none: "No checks",
  unknown: "Not read yet",
};

const joined = (parts: readonly (string | undefined)[]) => {
  const kept = parts.filter((part) => part !== undefined && part !== "");
  return kept.length === 0 ? undefined : kept.join(" · ");
};

/**
 * A PR's lines, each only when there is something to say: its checks, its review (the bot's, then
 * people's), its local check, its merge and what watches it. A settled PR says its state alone.
 */
export function sectionLines(
  pr: RepoPr,
  { babysit, ledger }: { babysit?: BabysitState | undefined; ledger?: WorkerPr | undefined },
): readonly SectionLine[] {
  if (pr.facts === undefined) return [];
  const marks = prMarksOf(pr.facts);
  const lines: SectionLine[] = [];
  if (marks.checks !== undefined) {
    lines.push({
      key: "checks",
      label: "Checks",
      mark: { group: "checks", mark: marks.checks },
      value: CHECKS_VALUE[marks.checks.kind] ?? marks.checks.word,
      more:
        marks.checks.kind === "failing" || marks.checks.kind === "fixing"
          ? joined(pr.failingChecks.map((name) => `${name} failing`))
          : undefined,
    });
  }
  const bot = marks.bot;
  const people = marks.review ?? marks.threads;
  if (bot !== undefined || people !== undefined) {
    lines.push({
      key: "review",
      label: "Review",
      mark: bot !== undefined ? { group: "bot", mark: bot } : { group: "review", mark: people! },
      value: bot !== undefined ? `Review bot: ${bot.word}` : people!.word,
      more: bot !== undefined ? people?.word : undefined,
    });
  }
  const local = localCheckText(ledger);
  if (local !== undefined) {
    lines.push({
      key: "local",
      label: "Local check",
      mark: { own: local.kind },
      value: local.text,
      more: undefined,
    });
  }
  const merge = marks.merge;
  if (merge !== undefined) {
    const waits = mergeWaitsOn(pr.facts).map((ref) => prRefText(ref, { compact: true }));
    const armed = marks.mergeAll.some((mark) => mark.kind === "armed");
    const said = new Set<string>(["waiting", armed ? "armed" : merge.kind]);
    const rest = marks.mergeAll.filter((mark) => !said.has(mark.kind)).map((mark) => mark.word);
    lines.push({
      key: "merge",
      label: "Merge",
      mark: { group: "merge", mark: merge },
      value: armed
        ? waits.length > 0
          ? `Merges when ready, after ${waits.join(", ")}`
          : "Merges when ready"
        : merge.kind === "waiting"
          ? `After ${waits.join(", ")}`
          : merge.word,
      more: joined([...rest, pr.mergeWaiting]),
    });
  }
  const watching =
    babysit !== undefined
      ? babysitBadgeLabel(babysit)
      : pr.bound?.reviewMonitor === true
        ? "Checks and review"
        : pr.bound?.monitor === true
          ? "Checks"
          : undefined;
  if (watching !== undefined) {
    lines.push({
      key: "watching",
      label: "Watching",
      mark: { own: "watching" },
      value: watching,
      more: babysit === undefined ? "wakes this thread" : undefined,
    });
  }
  return lines;
}

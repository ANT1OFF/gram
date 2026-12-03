import type { ChecksRollup, CiFixWorker, FeatureCardPr, WorkerPr } from "@gram/contracts";

import { ledgerPrFacts, prFactsOfCard } from "@/components/pr-facts";
import type { PrGlyphEntry } from "@/components/pr-glyph";
import { prGlyphLabel, prGlyphOf, type PrGlyphKind } from "@/components/pr-glyph-model";
import { prMarksOf, prUrlOf, type PrMarks } from "@/components/pr-marks-model";
import type { ReviewGlyphKind } from "@/components/review-glyph";

/** How many chips a row shows before the rest fold into a count. */
export const MAX_PR_CHIPS = 3;

/**
 * How many merged PRs a row draws one chip each: from this many on they fold into one "N merged",
 * so a worker that has merged a run of PRs keeps its line for what is still open.
 */
export const MERGED_FOLD_AT = 3;

/** A row's chips with its merged ones folded (`MERGED_FOLD_AT`): what is left, and the count. */
export interface FoldedChips {
  readonly chips: readonly PrChip[];
  /** How many merged PRs fold into the count; 0 when they stay chips. */
  readonly merged: number;
  /** One merged chip, for the count's glyph. */
  readonly mergedChip: PrChip | undefined;
}

export const foldMergedChips = (chips: readonly PrChip[]): FoldedChips => {
  const merged = chips.filter((chip) => chip.kind === "merged");
  if (merged.length < MERGED_FOLD_AT) return { chips, merged: 0, mergedChip: undefined };
  return {
    chips: chips.filter((chip) => chip.kind !== "merged"),
    merged: merged.length,
    mergedChip: merged[0],
  };
};

/** A chip's tint: red for what blocks the merge, an outline for what someone has to look at. */
export type PrChipTone = "danger" | "warning" | "merged" | "plain";

export interface PrChip {
  readonly entry: PrGlyphEntry;
  readonly kind: PrGlyphKind;
  /** The checks that gate the merge, else all of them. */
  readonly checks: ChecksRollup | undefined;
  /** The review bot's mark, when the bot has something to say. */
  readonly bot: BotKind | undefined;
  /** People's unresolved threads. */
  readonly people: number;
  readonly tone: PrChipTone;
  /** The PR vocabulary's marks for it, with what the worker's ledger row adds. */
  readonly marks: PrMarks;
  /** The chip's accessible name: the PR's state, its checks and what the bot and people say. */
  readonly label: string;
  /**
   * The repository's short name the chip shows before its number, once a row's PRs span more than
   * one repository (`repoLabels`); absent while they are all in one.
   */
  readonly repo?: string | undefined;
}

export type BotKind = Exclude<ReviewGlyphKind, "reviewerThreads">;

const DANGER_BOT = new Set<BotKind>(["blockers", "changesRequested"]);

/**
 * Failing checks its worker is fixing (`fixing`) are its worker's to act on, not the user's, so they
 * don't tint the chip on their own.
 */
export const prChipTone = (
  kind: PrGlyphKind,
  bot: BotKind | undefined,
  people = 0,
  fixing = false,
): PrChipTone => {
  if (kind === "merged") return "merged";
  if ((kind === "failing" && !fixing) || (bot !== undefined && DANGER_BOT.has(bot))) {
    return "danger";
  }
  if (kind === "changes" || kind === "conflicts" || bot === "findings" || people > 0) {
    return "warning";
  }
  return "plain";
};

const lower = (text: string) => `${text[0]!.toLowerCase()}${text.slice(1)}`;

const chipLabel = (entry: PrGlyphEntry, settled: boolean, marks: PrMarks, repo = "") => {
  const fixing = marks.checks?.kind === "fixing";
  const parts = [prGlyphLabel(entry.number, entry.facts, { fixing }).replace("#", `${repo}#`)];
  if (settled) return parts.join(", ");
  if (marks.review !== undefined) parts.push(lower(marks.review.detail));
  parts.push(...(entry.review?.label.split("\n") ?? []));
  if (marks.merge !== undefined) parts.push(...marks.merge.detail.split("\n").map(lower));
  return parts.join(", ");
};

const cardEntries = (prs: readonly FeatureCardPr[]): PrGlyphEntry[] =>
  prs.map((pr, index) => {
    const facts = prFactsOfCard(pr);
    return {
      key: `${pr.repo}#${pr.number}`,
      number: pr.number,
      repo: pr.repo,
      title: undefined,
      url: prUrlOf(pr),
      glyph: prGlyphOf(facts),
      label: prGlyphLabel(pr.number, facts),
      additions: undefined,
      deletions: undefined,
      notes: [],
      stale: false,
      own: index === 0,
      checks: pr.checks,
      review: undefined,
      peopleThreads: 0,
      facts,
    };
  });

/** The worker's ledger row, for what only the server knows of its PRs. */
export interface ChipLedger {
  readonly prs: readonly WorkerPr[];
  readonly worker: CiFixWorker | undefined;
}

const samePr = (pr: WorkerPr, entry: PrGlyphEntry) =>
  pr.number === entry.number && pr.repo.toLowerCase() === (entry.repo ?? "").toLowerCase();

const shortRepo = (repo: string) => repo.split("/").at(-1) ?? repo;

/**
 * The repository each chip names before its number, by its entry's key: its short name once the
 * PRs span more than one repository. Empty while they are all in one, where the number alone
 * tells them apart.
 */
export function repoLabels(entries: readonly PrGlyphEntry[]): ReadonlyMap<string, string> {
  const repos = new Set(entries.flatMap((entry) => entry.repo?.toLowerCase() ?? []));
  if (repos.size < 2) return new Map();
  return new Map(
    entries.flatMap((entry) =>
      entry.repo === undefined ? [] : [[entry.key, shortRepo(entry.repo)] as const],
    ),
  );
}

/**
 * A worker's chips in its card's order, its own PR first: from the thread's PRs, else its card's.
 * A closed PR is left out; a merged one stays, as the work it shipped, its checks and review done.
 * The ledger adds each PR's merge intent and dependencies, and whether its worker is fixing its CI.
 */
export function prChipsOf(
  entries: readonly PrGlyphEntry[],
  cardPrs: readonly FeatureCardPr[],
  ledger?: ChipLedger,
): readonly PrChip[] {
  const from = (entries.length > 0 ? entries : cardEntries(cardPrs)).filter(
    (entry) => entry.glyph.kind !== "closed",
  );
  const labels = repoLabels(from);
  return from.map((entry) => {
    const settled = entry.glyph.kind === "merged";
    const kind = entry.review?.kind;
    const bot = settled || kind === undefined || kind === "reviewerThreads" ? undefined : kind;
    const people = settled ? 0 : entry.peopleThreads;
    const checks = settled ? undefined : entry.checks;
    const row = ledger?.prs.find((pr) => samePr(pr, entry));
    const more = row === undefined ? undefined : ledgerPrFacts(row, ledger?.worker);
    const marks = prMarksOf({
      ...entry.facts,
      ...(more === undefined
        ? {}
        : {
            ciFixing: more.ciFixing,
            intent: entry.facts.intent ?? more.intent,
            dependsOn: more.dependsOn ?? entry.facts.dependsOn,
            mergeState: entry.facts.mergeState ?? more.mergeState,
          }),
    });
    const fixing = marks.checks?.kind === "fixing";
    const repo = labels.get(entry.key);
    const label = chipLabel(entry, settled, marks, repo && entry.repo);
    return {
      entry,
      kind: entry.glyph.kind,
      checks,
      bot,
      people,
      tone: prChipTone(entry.glyph.kind, bot, people, fixing),
      marks,
      label,
      repo,
    };
  });
}

/**
 * How many of a row's chips fit its line, by their widths as drawn: as many as fit whole, the rest
 * folding into the "+N" count (`plus` wide) beside what else the line holds (`rest`, the merged
 * count and the run chip). Where not even one fits whole, the first stays with its repository's
 * name given up (its `floors` width) if that fits, else it folds too; a lone PR always keeps its
 * chip. `folded` chips were past the first `MAX_PR_CHIPS` already.
 */
export function chipsThatFit({
  chips,
  floors,
  rest,
  plus,
  gap,
  room,
  folded,
}: {
  readonly chips: readonly number[];
  readonly floors: readonly number[];
  readonly rest: readonly number[];
  readonly plus: number;
  readonly gap: number;
  readonly room: number;
  readonly folded: number;
}): number {
  const fits = (shown: readonly number[]) => {
    const parts = [...shown, ...rest];
    if (chips.length - shown.length + folded > 0) parts.push(plus);
    return parts.reduce((sum, part) => sum + part + gap, -gap) <= room + 0.5;
  };
  let shown = chips.length;
  while (shown > 0 && !fits(chips.slice(0, shown))) shown--;
  if (shown > 0 || chips.length === 0) return shown;
  return fits(floors.slice(0, 1)) || (folded === 0 && chips.length === 1) ? 1 : 0;
}

import type { FeatureCardPr } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import type { PrGlyphEntry } from "@/components/pr-glyph";
import { prGlyphOf, type PrGlyphSource } from "@/components/pr-glyph-model";
import type { ReviewGlyphState } from "@/components/review-glyph";

import { chipsThatFit, foldMergedChips, prChipsOf, prChipTone } from "./overview-pr-chips-model";
import { byAttention } from "./pr-attention";

const entry = (
  number: number,
  source: Omit<PrGlyphSource, "bot">,
  review?: ReviewGlyphState,
  own = true,
  people = 0,
): PrGlyphEntry => ({
  key: `acme/api#${number}`,
  number,
  repo: "acme/api",
  title: `PR ${number}`,
  url: `https://github.com/acme/api/pull/${number}`,
  glyph: prGlyphOf(source),
  label: `PR #${number} ${prGlyphOf(source).word.toLowerCase()}`,
  additions: undefined,
  deletions: undefined,
  notes: [],
  stale: false,
  own,
  checks: source.requiredChecks ?? source.checks,
  review,
  peopleThreads: people,
  facts: {
    repo: "acme/api",
    number,
    ...source,
    checks: source.checks ?? undefined,
  },
});

describe("prChipTone", () => {
  it("is red for what blocks the merge, amber for what someone has to look at, else plain", () => {
    expect(prChipTone("failing", undefined)).toBe("danger");
    expect(prChipTone("ready", "blockers")).toBe("danger");
    expect(prChipTone("changes", "changesRequested")).toBe("danger");
    expect(prChipTone("changes", undefined)).toBe("warning");
    expect(prChipTone("conflicts", undefined)).toBe("warning");
    expect(prChipTone("ready", "findings")).toBe("warning");
    // People's threads count even when the bot approved.
    expect(prChipTone("ready", "approved", 2)).toBe("warning");
    expect(prChipTone("ready", "approved")).toBe("plain");
    expect(prChipTone("draft", "inFlight")).toBe("plain");
    expect(prChipTone("merged", "blockers")).toBe("merged");
  });
});

/** A worker's ledger row for #214, failing, its worker in `status`. */
const ledgerOf = (status: "running" | "needsInput" | "ended") => ({
  prs: [
    {
      repo: "acme/api",
      number: 214,
      state: "open" as const,
      checks: "failing",
      monitored: true as const,
    },
  ],
  worker: { state: "inReview" as const, status, pendingRequests: [] },
});

describe("prChipsOf", () => {
  it("keeps the thread's order, its checks and review, and leaves a closed PR out", () => {
    const chips = prChipsOf(
      [
        entry(
          214,
          { state: "OPEN", checks: "failing" },
          { kind: "blockers", label: "Review bot: 2 blocking findings" },
        ),
        entry(
          48,
          { state: "OPEN", isDraft: true, checks: "pending" },
          { kind: "inFlight", label: "Review bot: round in progress" },
          false,
        ),
        entry(12, { state: "CLOSED" }),
        entry(
          229,
          { state: "MERGED", checks: "passing" },
          { kind: "approved", label: "Review bot: approved" },
        ),
      ],
      [],
    );
    expect(
      chips.map((chip) => [chip.entry.number, chip.kind, chip.checks, chip.bot, chip.tone]),
    ).toEqual([
      [214, "failing", "failing", "blockers", "danger"],
      [48, "draft", "pending", "inFlight", "plain"],
      // Merged, its checks and review no longer matter.
      [229, "merged", undefined, undefined, "merged"],
    ]);
    expect(chips[0]!.label).toBe("PR #214 checks failing, Review bot: 2 blocking findings");
    expect(chips[2]!.label).toBe("PR #229 merged");
  });

  it("falls back to the card's PRs while the thread hasn't been read", () => {
    const card: FeatureCardPr[] = [
      { repo: "acme/api", number: 7, state: "open", checks: "passing" },
      { repo: "acme/web", number: 9, state: "merged" },
    ];
    const chips = prChipsOf([], card);
    expect(chips.map((chip) => [chip.entry.key, chip.kind, chip.checks, chip.bot])).toEqual([
      ["acme/api#7", "ready", "passing", undefined],
      ["acme/web#9", "merged", undefined, undefined],
    ]);
    expect(chips[0]!.entry.url).toBe("https://github.com/acme/api/pull/7");
    // The card lists the worker's own PR first.
    expect(chips.map((chip) => chip.entry.own)).toEqual([true, false]);
  });

  it("marks people's threads beside the bot's approval, and names the checks it shows", () => {
    const [chip] = prChipsOf(
      [
        entry(
          212,
          { state: "OPEN", checks: "failing", requiredChecks: "passing" },
          { kind: "approved", label: "Review bot: approved\nReviewers: 2 open threads" },
          true,
          2,
        ),
      ],
      [],
    );
    expect(chip).toMatchObject({ checks: "passing", bot: "approved", people: 2, tone: "warning" });
    expect(chip!.label).toBe(
      "PR #212 ready, checks passing, Review bot: approved, Reviewers: 2 open threads",
    );
  });

  it("is empty with no PRs", () => {
    expect(prChipsOf([], [])).toEqual([]);
  });

  it("reads failing CI its worker owns as being fixed: informational, not red", () => {
    const failing = entry(214, { state: "OPEN", checks: "failing" });
    const [fixing] = prChipsOf([failing], [], ledgerOf("running"));
    expect(fixing).toMatchObject({ tone: "plain", marks: { checks: { kind: "fixing" } } });
    expect(fixing!.label).toBe("PR #214 checks failing; its worker is fixing them");
    // A worker waiting on the user still owns them: its ask is what reaches the user.
    const [asking] = prChipsOf([failing], [], ledgerOf("needsInput"));
    expect(asking).toMatchObject({ tone: "plain", marks: { checks: { kind: "fixing" } } });
    // One whose thread is closed owns nothing: the chip reads them failing.
    const [orphaned] = prChipsOf([failing], [], ledgerOf("ended"));
    expect(orphaned).toMatchObject({ tone: "danger", marks: { checks: { kind: "failing" } } });
    // Without the ledger, as before.
    expect(prChipsOf([failing], [])[0]).toMatchObject({ tone: "danger" });
  });

  it("adds the ledger's merge intent, hold and dependencies to a PR's marks and name", () => {
    const ready = entry(215, { state: "OPEN", checks: "passing", mergeState: "CLEAN" });
    const [held] = prChipsOf([ready], [], {
      prs: [
        {
          repo: "acme/api",
          number: 215,
          state: "open",
          checks: "passing",
          mergeWhenReady: { hold: "after the release", heldBy: "orchestrator" },
          dependsOn: [{ repo: "acme/api", number: 214, state: "open", setBy: "orchestrator" }],
        },
      ],
      worker: undefined,
    });
    expect(held!.marks.merge).toEqual({
      kind: "held",
      word: "Paused",
      detail:
        "Merge paused by the orchestrator: after the release\nMerges after acme/api#214\nMerges when ready",
    });
    expect(held!.label).toBe(
      "PR #215 ready, checks passing, merge paused by the orchestrator: after the release, merges after acme/api#214, merges when ready",
    );
    // A merged PR's merge is done with.
    const [merged] = prChipsOf([entry(215, { state: "MERGED" })], [], {
      prs: [{ repo: "acme/api", number: 215, state: "merged", mergeWhenReady: {} }],
      worker: undefined,
    });
    expect(merged!.marks.merge).toBeUndefined();
  });

  it("draws a card-only PR's state and checks", () => {
    const [chip] = prChipsOf(
      [],
      [{ repo: "acme/api", number: 7, state: "open", checks: "pending" }],
    );
    expect(chip!.marks.state.kind).toBe("open");
    expect(chip!.marks.checks?.kind).toBe("pending");
  });
});

/** One open PR, then `merged` merged ones. */
const openThenMerged = (merged: number) =>
  prChipsOf(
    [
      entry(656, { state: "OPEN", checks: "pending" }),
      ...Array.from({ length: merged }, (_, index) => entry(600 + index, { state: "MERGED" })),
    ],
    [],
  );

describe("foldMergedChips", () => {
  it("keeps one or two merged PRs as chips", () => {
    const folded = foldMergedChips(openThenMerged(2));
    expect(folded.merged).toBe(0);
    expect(folded.chips.map((chip) => chip.entry.number)).toEqual([656, 600, 601]);
  });

  it("folds three or more merged PRs into a count, keeping the open ones as chips", () => {
    const folded = foldMergedChips(openThenMerged(9));
    expect(folded.merged).toBe(9);
    expect(folded.mergedChip?.kind).toBe("merged");
    expect(folded.chips.map((chip) => chip.entry.number)).toEqual([656]);
  });
});

const firstShown = (entries: readonly PrGlyphEntry[]) =>
  byAttention(prChipsOf(entries, [])).map((chip) => chip.entry.number);

describe("the chip a row shows first", () => {
  it("puts failing checks and conflicts before running checks, and green and merged last", () => {
    expect(
      firstShown([
        entry(1, { state: "MERGED" }),
        entry(2, { state: "OPEN", checks: "passing" }),
        entry(3, { state: "OPEN", checks: "pending" }),
        entry(4, { state: "OPEN", checks: "passing", mergeState: "DIRTY" }),
        entry(5, { state: "OPEN", checks: "failing" }),
      ]),
    ).toEqual([5, 4, 3, 2, 1]);
  });

  it("keeps the worker's own PR first among equals", () => {
    expect(
      firstShown([
        entry(10, { state: "OPEN", checks: "pending" }),
        entry(11, { state: "OPEN", checks: "pending" }, undefined, false),
        entry(12, { state: "OPEN", checks: "failing" }, undefined, false),
        entry(13, { state: "OPEN", checks: "pending" }, undefined, false),
      ]),
    ).toEqual([12, 10, 11, 13]);
  });
});

const inRepo = (repo: string, number: number): PrGlyphEntry => {
  const base = entry(number, { state: "OPEN", checks: "passing" });
  return { ...base, key: `${repo}#${number}`, repo, facts: { ...base.facts, repo } };
};

describe("a row's chips across repositories", () => {
  it("keeps the number while every PR is in one repository", () => {
    const chips = prChipsOf([inRepo("acme/web", 1109), inRepo("acme/web", 1110)], []);
    expect(chips.map((chip) => chip.repo)).toEqual([undefined, undefined]);
  });

  it("names each PR's repository once they span two, its whole name in the chip's", () => {
    const chips = prChipsOf(
      [inRepo("acme/web", 1109), inRepo("acme/api", 412), inRepo("Acme/API", 413)],
      [],
    );
    expect(chips.map((chip) => chip.repo)).toEqual(["web", "api", "API"]);
    expect(chips[1]!.label).toMatch(/^PR acme\/api#412 /);
  });

  it("leaves a closed PR out of the count", () => {
    const closed = { ...inRepo("acme/api", 9), glyph: prGlyphOf({ state: "CLOSED" }) };
    const chips = prChipsOf([inRepo("acme/web", 1109), closed], []);
    expect(chips.map((chip) => chip.repo)).toEqual([undefined]);
  });
});

// Chips 100, 80 and 80 wide, their repositories' names 30 of that; a "+N" 20; gaps of 4.
const fit = (room: number, more: Partial<Parameters<typeof chipsThatFit>[0]> = {}) =>
  chipsThatFit({
    chips: [100, 80, 80],
    floors: [70, 50, 50],
    rest: [],
    plus: 20,
    gap: 4,
    room,
    folded: 0,
    ...more,
  });

describe("how many chips fit a row's line", () => {
  it("draws every chip that fits whole and folds the rest into the count", () => {
    expect(fit(268)).toBe(3);
    expect(fit(267)).toBe(2);
    expect(fit(208)).toBe(2);
    expect(fit(207)).toBe(1);
  });

  it("leaves room for the count when chips were already past the first three", () => {
    expect(fit(268, { folded: 1 })).toBe(2);
  });

  it("leaves room for the merged count and the run chip", () => {
    expect(fit(268, { rest: [30] })).toBe(2);
  });

  it("keeps the first chip without its repository's name, else folds it too", () => {
    expect(fit(124)).toBe(1);
    expect(fit(94)).toBe(1);
    expect(fit(93)).toBe(0);
  });

  it("keeps a lone PR's chip however short the line", () => {
    expect(fit(10, { chips: [100], floors: [70] })).toBe(1);
  });
});

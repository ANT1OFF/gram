import {
  LOOKS_GOOD_LIMIT,
  withLooksGood,
  type PrStatus,
  type ThreadSummary,
} from "@gram/contracts";
import { describe, expect, it } from "vitest";

import { openPrOf, reviewablePr, reviewStage } from "./work-review";

// When finished work reaches the person, and what "Looks good" stands for: one commit, not a branch.

const HEAD = "a".repeat(40);

const summary = (
  pr: { [K in keyof PrStatus]?: PrStatus[K] | undefined } = {},
  boundPr?: Partial<NonNullable<ThreadSummary["thread"]["boundPr"]>>,
) =>
  ({
    git: {
      origin: "https://github.com/example/api",
      pr: {
        number: 7,
        url: "https://github.com/Example/api/pull/7",
        state: "OPEN",
        isDraft: false,
        checks: "passing",
        headMatches: true,
        headRefOid: HEAD,
        ...pr,
      },
    },
    thread: {
      boundPr: boundPr && { repo: "Example/api", number: 7, ...boundPr },
    },
  }) as unknown as ThreadSummary;

describe("a pull request to look at", () => {
  it("is open and green, and its key is the repository, number and commit", () => {
    expect(reviewablePr(summary())).toMatchObject({ head: HEAD, key: `example/api#7 ${HEAD}` });
  });

  it.each<[string, { [K in keyof PrStatus]?: PrStatus[K] | undefined }]>([
    ["a draft", { isDraft: true }],
    ["merged", { state: "MERGED" }],
    ["another branch's", { headMatches: false }],
    ["of an unknown commit", { headRefOid: undefined }],
    ["still running its checks", { checks: "pending" }],
    ["failing its checks", { checks: "failing" }],
    ["in conflict", { mergeState: "DIRTY" }],
    ["sent back by a reviewer", { reviewDecision: "CHANGES_REQUESTED" }],
  ])("is not one that is %s", (_, pr) => {
    expect(reviewablePr(summary(pr))).toBeUndefined();
  });

  it("is not one already set to merge by itself, though it is still open", () => {
    const merging = summary({}, { mergeWhenReady: {} as never });
    expect(reviewablePr(merging)).toBeUndefined();
    expect(openPrOf(merging)?.head).toBe(HEAD);
  });
});

describe("Looks good", () => {
  it("moves it to ship at that commit, and a new push brings it back for review", () => {
    const { key } = reviewablePr(summary())!;
    expect(reviewStage(summary(), new Set())).toBe("review");
    expect(reviewStage(summary(), new Set([key]))).toBe("ship");
    expect(reviewStage(summary({ headRefOid: "b".repeat(40) }), new Set([key]))).toBe("review");
    expect(reviewStage(undefined, new Set([key]))).toBeUndefined();
  });

  it("keeps one entry for a pull request, and takes back only its own", () => {
    const entries = withLooksGood(["x/y#1 a", "x/y#12 a"], "x/y#1 b", true);
    expect(entries).toEqual(["x/y#12 a", "x/y#1 b"]);
    expect(withLooksGood(entries, "x/y#1 b", false)).toEqual(["x/y#12 a"]);
    expect(withLooksGood(undefined, "x/y#1 b", true)).toEqual(["x/y#1 b"]);
  });

  it("lets the oldest go at the limit", () => {
    const full = Array.from({ length: LOOKS_GOOD_LIMIT }, (_, n) => `x/y#${n} a`);
    const next = withLooksGood(full, "x/z#1 a", true);
    expect(next).toHaveLength(LOOKS_GOOD_LIMIT);
    expect(next[0]).toBe("x/y#1 a");
    expect(next.at(-1)).toBe("x/z#1 a");
  });
});

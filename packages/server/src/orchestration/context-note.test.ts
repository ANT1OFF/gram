import type { UsageSummary } from "@gram/contracts";
import { describe, expect, it } from "vitest";
import { contextNote } from "./context-note.ts";

const reading = (contextTokens: number, contextWindow: number, compactsAt?: number) =>
  ({
    tokens: { inputTokens: 1, outputTokens: 1 },
    contextTokens,
    contextWindow,
    ...(compactsAt === undefined ? {} : { compactsAt }),
  }) satisfies UsageSummary;

const firstNoted = (window: number, compactsAt?: number): number => {
  for (let tokens = 0; tokens <= window; tokens += 100)
    if (contextNote(reading(tokens, window, compactsAt), false).noted) return tokens;
  return Infinity;
};

describe("contextNote", () => {
  // Claude Code 2.1.354 starts to compact 33,000 tokens before each of these sizes.
  it.each([
    { window: 1_000_000, compactsAt: 967_000, notedAt: 895_000 },
    { window: 400_000, compactsAt: 367_000, notedAt: 327_000 },
    { window: 300_000, compactsAt: 267_000, notedAt: 227_000 },
    { window: 200_000, compactsAt: 167_000, notedAt: 133_600 },
  ])("leaves room to write memory in before a $window window compacts", (size) => {
    expect(firstNoted(size.window, size.compactsAt)).toBe(size.notedAt);
    expect(size.compactsAt - size.notedAt).toBeGreaterThanOrEqual(
      Math.min(40_000, size.compactsAt * 0.2),
    );
  });

  it("comes at 90 % where the agent doesn't say when it compacts", () => {
    for (const window of [1_000_000, 400_000, 300_000, 200_000]) {
      expect(contextNote(reading(window * 0.89, window), false).noted).toBe(false);
      expect(contextNote(reading(window * 0.9, window), false).noted).toBe(true);
    }
  });

  it("says nothing without a reading, and keeps what was known", () => {
    expect(contextNote(undefined, false)).toEqual({ note: undefined, noted: false });
    expect(contextNote(undefined, true)).toEqual({ note: undefined, noted: true });
  });

  it("notes a crossing once, and again only after a reading below it", () => {
    const first = contextNote(reading(330_000, 400_000, 367_000), false);
    expect(first).toEqual({
      note: "Your context is 83 % full; write anything unsaved to memory.",
      noted: true,
    });
    const grown = contextNote(reading(360_000, 400_000, 367_000), first.noted);
    expect(grown).toEqual({ note: undefined, noted: true });
    const compacted = contextNote(reading(40_000, 400_000, 367_000), grown.noted);
    expect(compacted).toEqual({ note: undefined, noted: false });
    const again = contextNote(reading(330_000, 400_000, 367_000), compacted.noted);
    expect(again.note).toContain("83 % full");
  });
});

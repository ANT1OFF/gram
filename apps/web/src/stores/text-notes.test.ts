import type { ThreadId } from "@gram/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { takeTray, trayHolds } from "@/composer/context-tray";
import { useDiffCommentsStore } from "@/stores/diff-comments";

import {
  QUOTE_LIMIT,
  quoteOf,
  useTextNotesStore,
  withTextNotes,
  type TextNote,
} from "./text-notes";

const T = "t-1" as ThreadId;
const note = (overrides: Partial<TextNote> = {}): TextNote => ({
  id: "n1",
  source: { kind: "doc", label: "Plan: deterministic retry test" },
  quote: "Keep the real timers in the e2e suite.\n\nThey cover the backoff.",
  note: "Which e2e tests?",
  ...overrides,
});

afterEach(() => {
  useTextNotesStore.setState({ byThread: {} });
  useDiffCommentsStore.setState({ byThread: {} });
});

describe("withTextNotes", () => {
  it("quotes every line of the passage under where it came from, then the note, then the message", () => {
    const text = withTextNotes([note()], "Thanks.");
    expect(text).toContain('"Plan: deterministic retry test"');
    expect(text).toContain(
      "> Keep the real timers in the e2e suite.\n>\n> They cover the backoff.",
    );
    expect(text.indexOf("Which e2e tests?")).toBeGreaterThan(text.indexOf("> They cover"));
    expect(text.endsWith("Thanks.")).toBe(true);
    expect(withTextNotes([], "Thanks.")).toBe("Thanks.");
  });

  it("sends a bare quote when the note is empty", () => {
    const text = withTextNotes([note({ note: "  " })], "");
    expect(text.trimEnd().endsWith("> They cover the backoff.")).toBe(true);
  });
});

describe("quoteOf", () => {
  it("trims the selection and cuts a long one", () => {
    expect(quoteOf("  a\r\nb  ")).toBe("a\nb");
    expect(quoteOf("x".repeat(QUOTE_LIMIT + 50))).toHaveLength(QUOTE_LIMIT + 1);
  });
});

describe("the tray", () => {
  it("sends notes with diff comments in one message, and puts both back after a failed send", () => {
    useTextNotesStore.getState().add(T, note());
    useDiffCommentsStore.getState().add(T, {
      id: "c1",
      path: "src/a.ts",
      side: "new",
      start: 1,
      end: 1,
      snippet: "+a",
      note: "why?",
    });
    expect(trayHolds(T)).toBe(true);
    const tray = takeTray(T);
    expect(trayHolds(T)).toBe(false);
    const text = tray.message("Go.");
    expect(text).toContain("src/a.ts:1");
    expect(text).toContain("> Keep the real timers");
    expect(text.endsWith("Go.")).toBe(true);
    tray.restore();
    expect(useTextNotesStore.getState().byThread[T]).toEqual([note()]);
    expect(useDiffCommentsStore.getState().byThread[T]).toHaveLength(1);
  });
});

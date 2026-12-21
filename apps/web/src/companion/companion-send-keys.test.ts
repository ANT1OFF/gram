import { describe, expect, it } from "vitest";

import type { NeedsYouItem } from "@/orchestration/needs-you-items";

import { shownDecision } from "./companion-decide";
import { sendKey } from "./companion-say";

const key = (
  init: Partial<
    Record<"shiftKey" | "ctrlKey" | "metaKey" | "altKey" | "repeat" | "isComposing", boolean>
  > & {
    key?: string;
  } = {},
) => ({
  key: init.key ?? "Enter",
  shiftKey: init.shiftKey ?? false,
  ctrlKey: init.ctrlKey ?? false,
  metaKey: init.metaKey ?? false,
  altKey: init.altKey ?? false,
  repeat: init.repeat ?? false,
  isComposing: init.isComposing ?? false,
});

describe("the companion box's Enter", () => {
  it("sends and stays on Enter, sends and goes back on Mod+Enter", () => {
    expect(sendKey(key(), false)).toBe("send");
    expect(sendKey(key({ ctrlKey: true }), false)).toBe("sendAndReturn");
    expect(sendKey(key({ metaKey: true }), true)).toBe("sendAndReturn");
  });

  it("leaves Shift+Enter, Alt+Enter, other keys and composing text to the box", () => {
    expect(sendKey(key({ shiftKey: true }), false)).toBeUndefined();
    expect(sendKey(key({ altKey: true }), false)).toBeUndefined();
    expect(sendKey(key({ key: "a" }), false)).toBeUndefined();
    expect(sendKey(key({ isComposing: true }), false)).toBeUndefined();
    expect(sendKey(key({ ctrlKey: true }), true)).toBeUndefined();
    expect(sendKey(key({ metaKey: true }), false)).toBeUndefined();
  });

  it("sends nothing more while Enter is held", () => {
    expect(sendKey(key({ repeat: true }), false)).toBe("repeat");
    expect(sendKey(key({ repeat: true, ctrlKey: true }), false)).toBe("repeat");
  });
});

const ask = (id: string) => ({ key: id }) as NeedsYouItem;

describe("the decision on screen", () => {
  it("stays the same question when new ones arrive ahead of it", () => {
    const shown = { key: "b", index: 0 };
    expect(shownDecision([ask("b")], shown)).toBe(0);
    expect(shownDecision([ask("new"), ask("newer"), ask("b")], shown)).toBe(2);
  });

  it("moves to the one in its place when it is answered elsewhere", () => {
    expect(shownDecision([ask("a"), ask("c")], { key: "b", index: 1 })).toBe(1);
    expect(shownDecision([ask("a")], { key: "b", index: 1 })).toBe(0);
    expect(shownDecision([], { key: "b", index: 1 })).toBe(0);
  });
});

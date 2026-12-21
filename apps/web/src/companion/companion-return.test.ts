// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";

import { plainKeysReach } from "@/orchestration/ask-keys";

import { followPage } from "./companion-return";
import { useCompanion } from "./companion-store";

const get = (id: string) => document.getElementById(id) as HTMLElement;

const page = () => {
  document.body.innerHTML = `
    <main><p id="text">Some words on the page</p><textarea id="draft">half a thought</textarea></main>
    <div id="layer"><button id="icon">Gram</button><textarea id="say"></textarea></div>`;
  return {
    layer: get("layer"),
    draft: get("draft") as HTMLTextAreaElement,
    say: get("say"),
    icon: get("icon"),
  };
};

afterEach(() => {
  useCompanion.setState({ open: false, sheet: undefined, customizing: false });
  document.body.innerHTML = "";
});

describe("the page under the companion keeps its place", () => {
  it("gets focus and its caret back when the companion closes", () => {
    const { layer, draft, say } = page();
    draft.focus();
    draft.setSelectionRange(4, 6);
    const stop = followPage(layer);
    useCompanion.getState().setOpen(true);
    say.focus();
    expect(document.activeElement).toBe(say);
    useCompanion.getState().setOpen(false);
    expect(document.activeElement).toBe(draft);
    expect([draft.selectionStart, draft.selectionEnd]).toEqual([4, 6]);
    stop();
  });

  it("gets back a selection of the page's text", () => {
    const { layer, icon } = page();
    const text = document.getElementById("text")!.firstChild!;
    const range = document.createRange();
    range.setStart(text, 5);
    range.setEnd(text, 10);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    const stop = followPage(layer);
    icon.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    useCompanion.getState().setOpen(true);
    document.getSelection()!.removeAllRanges();
    icon.focus();
    useCompanion.getState().setOpen(false);
    expect(document.getSelection()!.toString()).toBe("words");
    stop();
  });

  it("leaves focus where the person moved on to in the page", () => {
    const { layer, draft, say } = page();
    const other = document.createElement("input");
    document.querySelector("main")!.append(other);
    draft.focus();
    const stop = followPage(layer);
    useCompanion.getState().setOpen(true);
    say.focus();
    other.focus();
    useCompanion.getState().setOpen(false);
    expect(document.activeElement).toBe(other);
    stop();
  });

  it("stays open over a sheet and only gives back once it is all shut", () => {
    const { layer, draft, say } = page();
    draft.focus();
    const stop = followPage(layer);
    useCompanion.getState().setOpen(true);
    say.focus();
    useCompanion.getState().showSheet({ kind: "decide" });
    useCompanion.getState().showSheet(undefined);
    expect(document.activeElement).toBe(say);
    useCompanion.getState().setOpen(false);
    expect(document.activeElement).toBe(draft);
    stop();
  });

  it("gives the keyboard back when the companion goes with it", () => {
    const { layer, draft, say } = page();
    draft.focus();
    const stop = followPage(layer);
    useCompanion.getState().setOpen(true);
    say.focus();
    layer.remove();
    stop();
    expect(document.activeElement).toBe(draft);
  });
});

describe("Escape under the companion", () => {
  it("steps back in the companion after a press in it left nothing focused", () => {
    const { layer, icon } = page();
    const stop = followPage(layer);
    icon.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    useCompanion.getState().setCustomizing(true);
    const reached: string[] = [];
    const onPage = (event: KeyboardEvent) => reached.push(event.key);
    window.addEventListener("keydown", onPage);
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(useCompanion.getState().customizing).toBe(false);
    expect(reached).toEqual([]);
    window.removeEventListener("keydown", onPage);
    stop();
  });

  it("leaves Escape to the page once the person is back in it", () => {
    const { layer, draft } = page();
    const stop = followPage(layer);
    useCompanion.getState().setOpen(true);
    draft.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(useCompanion.getState().open).toBe(true);
    stop();
  });
});

const press = (key: string) =>
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );

const heard = () => {
  const reached: string[] = [];
  const onPage = (event: KeyboardEvent) => reached.push(event.key);
  window.addEventListener("keydown", onPage);
  return { reached, stop: () => window.removeEventListener("keydown", onPage) };
};

describe("the page's shortcuts under the companion", () => {
  it("never hears a key after a press on the companion's plain text left focus on the page's body", () => {
    const { layer } = page();
    const words = document.createElement("p");
    words.textContent = "A reply";
    layer.append(words);
    const stop = followPage(layer);
    useCompanion.getState().setOpen(true);
    const ear = heard();
    words.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    expect(document.activeElement).toBe(document.body);
    press("1");
    press("2");
    press("a");
    expect(ear.reached).toEqual([]);
    ear.stop();
    stop();
  });

  it("hears them again once the person presses back in the page, or the companion closes", () => {
    const { layer, draft, icon } = page();
    const stop = followPage(layer);
    useCompanion.getState().setOpen(true);
    const ear = heard();
    icon.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    press("1");
    draft.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    press("1");
    icon.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    press("1");
    useCompanion.getState().setOpen(false);
    (document.activeElement as HTMLElement | null)?.blur();
    press("1");
    expect(ear.reached).toEqual(["1", "1"]);
    ear.stop();
    stop();
  });
});

describe("page key handlers that listen before the companion does", () => {
  it("find their plain keys out of reach and taken, and keep copying and Tab", () => {
    const { layer, draft, icon } = page();
    const seen: { key: string; reach: boolean; taken: () => boolean }[] = [];
    const early = (event: KeyboardEvent) =>
      seen.push({
        key: event.key,
        reach: plainKeysReach(event.target as Element, document.body),
        taken: () => event.defaultPrevented,
      });
    window.addEventListener("keydown", early, true);
    const stop = followPage(layer);
    useCompanion.getState().setOpen(true);
    icon.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    press("1");
    press("Enter");
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "c", ctrlKey: true, bubbles: true, cancelable: true }),
    );
    press("Tab");
    expect(seen.map((each) => [each.key, each.reach, each.taken()])).toEqual([
      ["1", false, true],
      ["Enter", false, true],
      ["c", false, false],
      ["Tab", false, false],
    ]);
    draft.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    expect(plainKeysReach(document.body, document.body)).toBe(true);
    window.removeEventListener("keydown", early, true);
    stop();
    expect(plainKeysReach(document.body, document.body)).toBe(true);
  });

  it("leave Escape to a pinned peek, so it closes and the chat stays", () => {
    const { layer, icon } = page();
    const peek = document.createElement("div");
    peek.dataset["testid"] = "companion-peek";
    peek.dataset["pinned"] = "true";
    layer.append(peek);
    const stop = followPage(layer);
    useCompanion.getState().setOpen(true);
    icon.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    press("Escape");
    expect(useCompanion.getState().open).toBe(true);
    peek.remove();
    press("Escape");
    expect(useCompanion.getState().open).toBe(false);
    stop();
  });
});

describe("reaching the companion by keyboard", () => {
  it("keeps where the page's focus was when Tab moves into the companion", () => {
    const { layer, draft, icon } = page();
    draft.focus();
    draft.setSelectionRange(2, 3);
    const stop = followPage(layer);
    icon.focus();
    useCompanion.getState().setOpen(true);
    useCompanion.getState().setOpen(false);
    expect(document.activeElement).toBe(draft);
    expect([draft.selectionStart, draft.selectionEnd]).toEqual([2, 3]);
    stop();
  });
});

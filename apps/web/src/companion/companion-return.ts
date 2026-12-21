import { shortcutPressed } from "@/keyboard/bindings";
import { holdBodyKeys } from "@/keyboard/key-hold";

import { stepBack } from "./companion-host";
import { useCompanion, type CompanionState } from "./companion-store";

interface PagePlace {
  readonly element: HTMLElement | undefined;
  readonly ranges: readonly Range[];
}

const NOWHERE: PagePlace = { element: undefined, ranges: [] };

const shut = (s: Pick<CompanionState, "open" | "sheet" | "customizing">): boolean =>
  !s.open && s.sheet === undefined && !s.customizing;

const typing = (element: HTMLElement): boolean =>
  element.isContentEditable ||
  element instanceof HTMLTextAreaElement ||
  (element instanceof HTMLInputElement &&
    !["button", "checkbox", "radio", "submit"].includes(element.type));

/**
 * Follows where the person is on the page under the companion floating over it (`layer`): the
 * element that had focus and what was selected, kept from before the companion took them. When the
 * companion closes with the keyboard still in it, focus and the selection go back there, without
 * scrolling the page; a person who moved on in the page since keeps where they are. Escape with
 * nothing focused after the person last pressed in the companion steps back in the companion, not
 * the page, and no other key reaches the page's shortcuts (a "1" never answers the page's approval)
 * until the person goes back to the page or the companion closes. Returns the stop, which also
 * hands the keyboard back when the layer goes.
 */
export function followPage(layer: HTMLElement): () => void {
  let place: PagePlace = NOWHERE;
  let held = false;
  let release: (() => void) | undefined;
  const hold = (on: boolean) => {
    held = on;
    if (on) release ??= holdBodyKeys();
    else {
      release?.();
      release = undefined;
    }
  };
  const inLayer = (node: Node | null) => node !== null && layer.contains(node);
  const note = () => {
    if (held) return;
    const active = document.activeElement;
    const element =
      active instanceof HTMLElement && active !== document.body && !inLayer(active)
        ? active
        : undefined;
    const selection = document.getSelection();
    const ranges: Range[] = [];
    if (selection !== null && !inLayer(selection.anchorNode) && !inLayer(selection.focusNode))
      for (let index = 0; index < selection.rangeCount; index++)
        ranges.push(selection.getRangeAt(index).cloneRange());
    place = { element, ranges };
  };
  const take = () => {
    if (held) return;
    note();
    hold(true);
  };
  const onFocusIn = (event: FocusEvent) => {
    if (event.target instanceof Node && inLayer(event.target)) {
      hold(true);
      return;
    }
    hold(false);
    note();
  };
  const onPointerDown = (event: PointerEvent) => {
    if (event.target instanceof Node && inLayer(event.target)) take();
    else hold(false);
  };
  const giveBack = () => {
    const active = document.activeElement;
    const stillHere = active === null || active === document.body || inLayer(active);
    const back = place;
    hold(false);
    if (!stillHere) return;
    if (back.element !== undefined && back.element.isConnected)
      back.element.focus({ preventScroll: true, focusVisible: typing(back.element) });
    else if (active instanceof HTMLElement && inLayer(active)) active.blur();
    if (back.element instanceof HTMLInputElement || back.element instanceof HTMLTextAreaElement)
      return;
    const kept = back.ranges.filter(
      (range) => range.startContainer.isConnected && range.endContainer.isConnected,
    );
    if (kept.length === 0) return;
    const selection = document.getSelection();
    if (selection === null) return;
    selection.removeAllRanges();
    for (const range of kept) selection.addRange(range);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (!held || event.defaultPrevented) return;
    const target = event.target;
    if (target !== document.body && target !== document.documentElement && target !== document)
      return;
    if (shortcutPressed("view.companion", event)) return;
    event.stopPropagation();
    if (event.key !== "Escape") {
      const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
      if (plain && (event.key.length === 1 || event.key === "Enter")) event.preventDefault();
      return;
    }
    if (layer.querySelector("[data-testid='companion-peek'][data-pinned]") !== null) return;
    event.preventDefault();
    stepBack("overlay");
  };
  note();
  window.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("selectionchange", note);
  document.addEventListener("focusin", onFocusIn, true);
  document.addEventListener("pointerdown", onPointerDown, true);
  const stopFollowing = useCompanion.subscribe((now, before) => {
    if (!shut(before) && shut(now)) giveBack();
    else if (shut(before) && !shut(now)) take();
  });
  return () => {
    stopFollowing();
    window.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("selectionchange", note);
    document.removeEventListener("focusin", onFocusIn, true);
    document.removeEventListener("pointerdown", onPointerDown, true);
    giveBack();
  };
}

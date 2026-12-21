import type { CompanionCorner } from "@gram/contracts";
import type { CSSProperties, RefObject } from "react";

import { useSubscription } from "@/lib/effects";
import { sleep } from "@/lib/sleep";
import { painted } from "@/lib/timers";

import type { Placement } from "./companion-position";
import { desktopCompanion } from "./desktop-companion";

export const WINDOW_INSET = 12;

/** The side of the window at rest: the icon and its margin. */
export const RESTING_WINDOW = 64;

const FIT_WAIT_MS = 400;

const HIDDEN_DRAWN_FRAMES = 2;

const afterFrames = async (count: number): Promise<void> => {
  for (let frame = 0; frame < count; frame += 1) await painted();
};

interface Size {
  readonly width: number;
  readonly height: number;
}

interface Hold {
  readonly release: () => void;
  readonly on: () => boolean;
  readonly moves: boolean;
  readonly drawn: Promise<void>;
}

const holdUntil = (
  fitted: () => boolean,
  moves: boolean,
  drawn: Promise<void> | undefined,
): Hold => {
  const root = document.documentElement;
  let holding = true;
  const release = () => {
    if (!holding) return;
    holding = false;
    window.removeEventListener("resize", check);
    delete root.dataset["companionFitting"];
  };
  const check = () => {
    if (fitted()) release();
  };
  void sleep(FIT_WAIT_MS).then(release);
  root.dataset["companionFitting"] = moves ? "move" : "";
  window.addEventListener("resize", check);
  return {
    release,
    on: () => holding,
    moves,
    drawn: drawn ?? afterFrames(HIDDEN_DRAWN_FRAMES),
  };
};

let dragRoom: Size | undefined;
const roomChanged = new Set<() => void>();

/**
 * While a surface is dragged to a size the window stays as it is, and with `room` it first
 * reaches that much further from the icon's corner, so the page alone draws the drag. A window
 * resized on every pointer move is a frame or more behind the page: the icon shakes and the
 * surface is cut off or hidden. `undefined` ends it and the window fits what is there again.
 */
export const holdRoom = (room: Size | undefined): void => {
  dragRoom = room;
  for (const tell of roomChanged) tell();
};

export const cornerStyle = ({ vertical, horizontal }: Placement): CSSProperties => ({
  ...(vertical === "below" ? { top: WINDOW_INSET } : { bottom: WINDOW_INSET }),
  ...(horizontal === "end" ? { right: WINDOW_INSET } : { left: WINDOW_INSET }),
});

export const placementAt = (corner: CompanionCorner): Placement => ({
  vertical: corner.startsWith("top") ? "below" : "above",
  horizontal: corner.endsWith("right") ? "end" : "start",
});

export const findPlacement = (windowed: boolean, found: (placement: Placement) => void): void => {
  const bridge = windowed ? desktopCompanion() : undefined;
  if (bridge === undefined) return;
  void bridge.placement().then(
    (corner) => found(placementAt(corner)),
    (error: unknown) => console.error("companion: placement", error),
  );
};

export const cornerOf = ({ vertical, horizontal }: Placement): CompanionCorner =>
  `${vertical === "below" ? "top" : "bottom"}-${horizontal === "end" ? "right" : "left"}`;

/**
 * The size the window needs for the icon at `root` and all that shows beside it, by layout: the
 * same before and after the window itself has changed size.
 */
export const windowSize = (root: HTMLElement, placement: Placement): Size => {
  window.scrollTo(0, 0);
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  const base = root.getBoundingClientRect();
  const hint = root.querySelector<HTMLElement>(":scope > .companion-hint");
  const hintFitsBesideIcon = hint !== null && hint.offsetHeight <= root.offsetHeight;
  for (const element of [
    root,
    ...root.querySelectorAll<HTMLElement>(":scope > *, :scope > .companion-beside > *"),
  ]) {
    const box = layoutBox(element, root, base);
    if (box === undefined) continue;
    left = Math.min(left, box.left);
    top = Math.min(top, box.top);
    right = Math.max(right, box.right);
    bottom = Math.max(bottom, box.bottom);
  }
  return {
    width: Math.ceil(
      (placement.horizontal === "end" ? window.innerWidth - left : right) + WINDOW_INSET,
    ),
    height: hintFitsBesideIcon
      ? Math.max(RESTING_WINDOW, root.offsetHeight + 2 * WINDOW_INSET)
      : Math.ceil(
          (placement.vertical === "below" ? bottom : window.innerHeight - top) + WINDOW_INSET,
        ),
  };
};

export function useWindowFit(
  windowed: boolean,
  anchor: RefObject<HTMLDivElement | null>,
  placement: Placement,
  resting: boolean,
  steady: boolean,
  placed: boolean,
): void {
  useSubscription(() => {
    const root = anchor.current;
    const bridge = desktopCompanion();
    if (!windowed || root === null || bridge === undefined || !placed) return undefined;
    if (resting) {
      bridge.fit({ width: RESTING_WINDOW, height: RESTING_WINDOW, corner: cornerOf(placement) });
      return undefined;
    }
    const end = placement.horizontal === "end";
    const below = placement.vertical === "below";
    let held: Size = { width: 0, height: 0 };
    let room: Size | undefined;
    let hold: Hold | undefined;
    let asked = 0;
    let stopped = false;
    const measured = () => windowSize(root, placement);
    const fit = (opened: boolean) => {
      const wanted = dragRoom;
      if (wanted !== undefined && room !== undefined) {
        if (wanted.width === room.width && wanted.height === room.height) return;
      }
      const dragging = wanted !== undefined && room !== undefined;
      const now = dragging ? held : measured();
      const size = steady
        ? { width: Math.max(now.width, held.width), height: Math.max(now.height, held.height) }
        : now;
      if (size.width === held.width && size.height === held.height && wanted === room) return;
      const leaving = wanted === undefined && room !== undefined;
      held = size;
      room = wanted;
      const wider = size.width > window.innerWidth + 1;
      const taller = size.height > window.innerHeight + 1;
      const reaches = wanted !== undefined && (wanted.width > 0 || wanted.height > 0);
      const back =
        leaving &&
        ((end && window.innerWidth > size.width + 1) ||
          (!below && window.innerHeight > size.height + 1));
      const moves =
        back ||
        ((wider || (wanted !== undefined && wanted.width > 0)) && end) ||
        ((taller || (wanted !== undefined && wanted.height > 0)) && !below);
      const last = hold;
      const lasting = last?.on() === true;
      last?.release();
      hold =
        ((wider || taller) && (opened || lasting)) || (reaches && moves) || back
          ? holdUntil(
              reaches || back
                ? () => true
                : () =>
                    window.innerWidth + 1 >= size.width && window.innerHeight + 1 >= size.height,
              moves,
              lasting && (last.moves || !moves) ? last.drawn : undefined,
            )
          : undefined;
      const request = {
        ...size,
        corner: cornerOf(placement),
        ...(wanted === undefined ? {} : { room: wanted }),
      };
      asked += 1;
      const mine = asked;
      if (hold === undefined || !moves) {
        bridge.fit(request);
        return;
      }
      void hold.drawn.then(() => {
        if (mine === asked && !stopped) bridge.fit(request);
      });
    };
    const observer = new ResizeObserver(() => fit(false));
    const watch = () => {
      observer.observe(root);
      for (const box of root.querySelectorAll(":scope > *, :scope > .companion-beside > *"))
        observer.observe(box);
      fit(true);
    };
    const swapped = new MutationObserver(watch);
    swapped.observe(root, { childList: true });
    for (const beside of root.querySelectorAll(":scope > .companion-beside"))
      swapped.observe(beside, { childList: true });
    const onRoom = () => fit(false);
    roomChanged.add(onRoom);
    watch();
    return () => {
      stopped = true;
      roomChanged.delete(onRoom);
      observer.disconnect();
      swapped.disconnect();
      hold?.release();
    };
  }, [windowed, anchor, placement, resting, steady, placed]);
}

const layoutBox = (element: HTMLElement, root: HTMLElement, base: DOMRect) => {
  if (element.offsetWidth === 0 && element.offsetHeight === 0) return undefined;
  let x = 0;
  let y = 0;
  let node: Element | null = element;
  while (node instanceof HTMLElement && node !== root) {
    x += node.offsetLeft;
    y += node.offsetTop;
    node = node.offsetParent;
  }
  const left = element === root ? base.left : base.left + x;
  const top = element === root ? base.top : base.top + y;
  return { left, top, right: left + element.offsetWidth, bottom: top + element.offsetHeight };
};

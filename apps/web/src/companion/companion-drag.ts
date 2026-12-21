import { useRef, useState, type MouseEvent, type PointerEvent, type RefObject } from "react";
import { useLatest, useLayoutSync, useSubscription } from "@/lib/effects";
import { useRepeatingTimeout } from "@/lib/timers";
import {
  DRAG_THRESHOLD,
  ICON_SIZE,
  pressOrigin,
  snapDock,
  type Point,
  type Placement,
} from "./companion-position";
import { cornerOf, WINDOW_INSET, RESTING_WINDOW, windowSize } from "./companion-window-fit";
import { useCompanion } from "./companion-store";
import { desktopCompanion, leaveCompanion } from "./desktop-companion";

const hintShift = (root: HTMLElement | null, placement: Placement): Point | undefined => {
  if (root === null) return undefined;
  const size = windowSize(root, placement);
  return {
    x: placement.horizontal === "end" ? size.width - RESTING_WINDOW : 0,
    y: placement.vertical === "above" ? size.height - RESTING_WINDOW : 0,
  };
};

function placeDraggedInThisFrame(anchor: HTMLElement | null, at: Point) {
  if (anchor === null) return;
  if (anchor.dataset["dragging"] === undefined) anchor.dataset["dragging"] = "true";
  anchor.style.left = `${at.x}px`;
  anchor.style.top = `${at.y}px`;
}

/** One captured pointer owns a press until release, cancellation or focus loss. */
export function useAvatarDrag({
  anchor,
  windowed,
  placement,
  hinting,
  nativeDragging,
  setNativeDragging,
  onPress,
  onTap,
  onDrop,
}: {
  anchor: RefObject<HTMLDivElement | null>;
  windowed: boolean;
  placement: Placement;
  hinting: boolean;
  nativeDragging: boolean;
  setNativeDragging: (active: boolean) => void;
  onPress: () => void;
  onTap: () => void;
  onDrop: () => void;
}) {
  const setDock = useCompanion((s) => s.setDock);
  const press = useRef<
    | {
        pointerId: number;
        target: HTMLButtonElement;
        start: Point;
        offset: Point;
        moved: boolean;
        shift: Point | undefined;
        bounds: DOMRect | undefined;
        at: Point | undefined;
      }
    | undefined
  >(undefined);
  const [dragging, setDragging] = useState<Point | undefined>(undefined);
  const dragged = useRef(false);
  const moving = useRef(false);
  const area = () => anchor.current?.parentElement?.getBoundingClientRect();
  const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    onPress();
    if (event.button !== 0 || press.current !== undefined) return;
    dragged.current = false;
    const box = anchor.current?.getBoundingClientRect();
    if (box === undefined) return;
    press.current = {
      pointerId: event.pointerId,
      target: event.currentTarget,
      start: { x: event.clientX, y: event.clientY },
      offset: { x: event.clientX - box.left, y: event.clientY - box.top },
      moved: false,
      shift: windowed && hinting ? hintShift(anchor.current, placement) : undefined,
      bounds: area(),
      at: undefined,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const held = press.current;
    const bounds = held?.bounds;
    if (held === undefined || held.pointerId !== event.pointerId || bounds === undefined) return;
    if ((event.buttons & 1) === 0) {
      endPress();
      return;
    }
    if (held.shift !== undefined && !held.moved)
      held.start = pressOrigin(held.start, held.shift, { x: event.clientX, y: event.clientY });
    const dx = event.clientX - held.start.x;
    const dy = event.clientY - held.start.y;
    if (!held.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    const starting = !held.moved;
    held.moved = true;
    if (windowed) {
      const bridge = desktopCompanion();
      if (bridge?.dragStart !== undefined) {
        if (starting) {
          setNativeDragging(true);
          bridge.dragStart({
            x: WINDOW_INSET + held.offset.x,
            y: WINDOW_INSET + held.offset.y,
            corner: cornerOf(placement),
          });
        }
        return;
      }
      if (bridge === undefined || moving.current) return;
      moving.current = true;
      void bridge
        .moveBy({ dx, dy })
        .catch((error: unknown) => console.error("companion: move", error))
        .finally(() => {
          moving.current = false;
        });
      return;
    }
    const at = {
      x: Math.max(
        0,
        Math.min(event.clientX - bounds.left - held.offset.x, bounds.width - ICON_SIZE),
      ),
      y: Math.max(
        0,
        Math.min(event.clientY - bounds.top - held.offset.y, bounds.height - ICON_SIZE),
      ),
    };
    held.at = at;
    if (starting) setDragging(at);
    placeDraggedInThisFrame(anchor.current, at);
  };
  useLayoutSync(() => {
    const at = press.current?.at;
    if (dragging !== undefined && at !== undefined) placeDraggedInThisFrame(anchor.current, at);
  }, [anchor, dragging]);
  const endPress = (released = false) => {
    const held = press.current;
    const bounds = held?.bounds;
    press.current = undefined;
    if (held === undefined) return;
    dragged.current = held.moved || !released;
    if (!held.moved) return;
    if (windowed) {
      setNativeDragging(false);
      desktopCompanion()?.dragEnd?.(!released);
      onDrop();
      return;
    }
    if (held.at !== undefined && bounds !== undefined) setDock(snapDock(held.at, bounds));
    setDragging(undefined);
  };
  useRepeatingTimeout(
    nativeDragging,
    () => 1000,
    () => {
      const held = press.current;
      if (held?.target.hasPointerCapture(held.pointerId)) desktopCompanion()?.dragHeld?.();
      else endPress();
    },
  );
  const ending = useLatest(endPress);
  useSubscription(() => {
    const end = () => ending.current();
    const release = (event: globalThis.PointerEvent) => {
      if (press.current?.pointerId === event.pointerId) ending.current(event.type === "pointerup");
    };
    const hidden = () => {
      if (document.visibilityState === "hidden") end();
    };
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
    window.addEventListener("blur", end);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", release, true);
      window.removeEventListener("blur", end);
      document.removeEventListener("visibilitychange", hidden);
      end();
    };
  }, [ending]);
  const onClick = (event: MouseEvent<HTMLButtonElement>) => {
    // A click can follow a captured drag. Keyboard activation has no pointer sequence.
    if (event.detail !== 0 && dragged.current) return;
    onTap();
  };
  const onLostCapture = (event: PointerEvent<HTMLButtonElement>) => {
    if (press.current?.pointerId === event.pointerId) endPress();
  };
  const onDoubleClick = () => {
    if (!dragged.current) leaveCompanion();
  };
  return {
    dragging,
    handlers: { onPointerDown, onPointerMove, onLostCapture, onClick, onDoubleClick },
  };
}

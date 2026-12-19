import { kitClampGaze, kitGazeLimit, type KitEyes } from "@gram/contracts";
import type { RefObject } from "react";

import { listen, useSubscription } from "@/lib/effects";
import { createFrameCoalescer } from "@/lib/timers";

const PX_PER_UNIT = 120;

/** The gaze vector for a pointer `dx`, `dy` px from the face's centre, clamped to `eyes`' limit. */
export function gazeOf(dx: number, dy: number, eyes: KitEyes, range: number) {
  const limit = kitGazeLimit(eyes, range);
  const clamped = kitClampGaze(
    { x: (dx / PX_PER_UNIT) * limit.x, y: (dy / PX_PER_UNIT) * limit.y },
    limit,
  );
  return { x: Math.round(clamped.x * 100) / 100, y: Math.round(clamped.y * 100) / 100 };
}

/**
 * Points the eyes of the face in `root` at the pointer while `enabled`, as `--gaze-x` and
 * `--gaze-y`, one write a frame. Leaving the window or losing focus looks ahead again.
 */
export function useGaze(
  root: RefObject<SVGSVGElement | null>,
  enabled: boolean,
  eyes: KitEyes,
  range: number,
): void {
  useSubscription(() => {
    const svg = root.current;
    if (!enabled || svg === null) return;
    const write = (x: number, y: number) => {
      svg.style.setProperty("--gaze-x", `${x}px`);
      svg.style.setProperty("--gaze-y", `${y}px`);
    };
    const frame = createFrameCoalescer((point: { x: number; y: number }) => {
      const box = svg.getBoundingClientRect();
      const gaze = gazeOf(
        point.x - (box.left + box.width / 2),
        point.y - (box.top + box.height / 2),
        eyes,
        range,
      );
      write(gaze.x, gaze.y);
    });
    const reset = () => {
      frame.cancel();
      write(0, 0);
    };
    const stops = [
      listen(window, "pointermove", (event) => frame.push({ x: event.clientX, y: event.clientY })),
      listen(document, "pointerleave", reset),
      listen(window, "blur", reset),
    ];
    return () => {
      for (const stop of stops) stop();
      reset();
    };
  }, [root, enabled, eyes, range]);
}

import { LOOKS, easingCss, springToCss } from "@gram/themes";
import { useCallback } from "react";

import { cn } from "@/lib/utils";
import { useThemeStore } from "@/theme/store";

import { useMotionLevel } from "./level";

const leftInThisCommit = new Map<string, DOMRect>();

/**
 * The selected segment's background, rendered inside whichever segment is selected. When the
 * selection moves, it slides across from the old segment by transform with the look's snappy
 * preset; under Reduced and Off it simply appears under the new one. The browser moves it, with no
 * animation library: every page of an embedding app loads this. `group` must be unique to the
 * control on screen, so a `useId`: two panes showing the same control must not trade slabs. The
 * segment needs `relative` and the control `isolate`, so the slab sits under every segment's label
 * as it passes.
 */
export function SegmentSlab({ group, className }: { group: string; className?: string }) {
  const level = useMotionLevel();
  const look = useThemeStore((s) => s.look);
  const slideHere = useCallback(
    (element: HTMLSpanElement) => {
      const from = leftInThisCommit.get(group);
      leftInThisCommit.delete(group);
      const to = element.getBoundingClientRect();
      if (from !== undefined && level === "full" && to.width > 0 && to.height > 0) {
        const preset = LOOKS[look].motion.springs.snappy;
        const { duration, easing } =
          preset.type === "spring"
            ? springToCss(preset)
            : { duration: preset.duration, easing: easingCss(preset.easing) };
        element.animate?.(
          {
            transform: [
              `translate(${from.x - to.x}px, ${from.y - to.y}px) scale(${from.width / to.width}, ${from.height / to.height})`,
              "none",
            ],
            transformOrigin: ["0 0", "0 0"],
          },
          { duration, easing },
        );
      }
      return () => {
        leftInThisCommit.set(group, element.getBoundingClientRect());
        queueMicrotask(() => leftInThisCommit.delete(group));
      };
    },
    [group, level, look],
  );
  return (
    <span
      ref={slideHere}
      aria-hidden
      data-testid="segment-slab"
      className={cn("gram-segment-slab absolute inset-0 -z-10 rounded-[inherit]", className)}
    />
  );
}

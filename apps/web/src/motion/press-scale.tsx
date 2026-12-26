import * as m from "motion/react-m";
import { useState, type PointerEvent, type ReactNode } from "react";

import { cn } from "@/lib/utils";

import { useMotionLevel, usePresetTransition } from "./hooks";

/**
 * Shrinks its children slightly while pressed, and grows them by `hover` under the pointer when
 * given; still under Reduced and Off. The press is followed here and not with `whileTap`, which
 * makes the frame a tab stop of its own in front of the button.
 */
export function PressScale({
  scale = 0.97,
  hover,
  className,
  children,
}: {
  scale?: number;
  hover?: number | undefined;
  className?: string;
  children: ReactNode;
}) {
  const level = useMotionLevel();
  const snappy = usePresetTransition("snappy");
  const [pressed, setPressed] = useState(false);
  const moves = level === "full";
  const release = () => setPressed(false);
  return (
    <m.div
      className={cn("inline-flex", className)}
      transition={snappy}
      initial={false}
      animate={{ scale: moves && pressed ? scale : 1 }}
      {...(moves && !pressed && hover !== undefined ? { whileHover: { scale: hover } } : {})}
      onPointerDown={(event: PointerEvent) => setPressed(event.isPrimary && event.button === 0)}
      onPointerUp={release}
      onPointerLeave={release}
      onPointerCancel={release}
    >
      {children}
    </m.div>
  );
}

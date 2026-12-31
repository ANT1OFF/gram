import { LOOKS, type MotionPersonality } from "@gram/themes";
import type { Transition } from "motion/react";

import { useThemeStore } from "@/theme/store";

import { useMotionLevel } from "./level";
import { toTransition } from "./transitions";

export { useMotionLevel };

export function useLookMotion(): MotionPersonality {
  return LOOKS[useThemeStore((s) => s.look)].motion;
}

/** The current look's `snappy` / `gentle` / `bouncy` preset as a Motion transition. */
export function usePresetTransition(kind: keyof MotionPersonality["springs"]): Transition {
  return toTransition(useLookMotion().springs[kind], useMotionLevel());
}

import { useThemeStore } from "@/theme/store";
import { useSystemPrefs } from "@/theme/system";
import { resolveMotion, type ResolvedMotion } from "@/theme/theme";

/** How much moves: the person's choice, or what their system asks for. */
export function useMotionLevel(): ResolvedMotion {
  const pref = useThemeStore((s) => s.motion);
  const { prefersReducedMotion } = useSystemPrefs();
  return resolveMotion(pref, prefersReducedMotion);
}

import { normalizeHex } from "./color.ts";
import type { Mode } from "./palette.ts";

/** How many chart colours a palette gives: `--chart-1` to `--chart-8`. */
export const CHART_SLOTS = 8;

/**
 * Series colours for charts in apps that embed Gram, after the first, which is the accent. Ordered
 * so neighbours stay apart for colour-blind readers; each mode has its own steps against its own
 * surfaces. Gram's own usage charts keep their provider colours: those mark who, not which series.
 */
export const CHART_COLORS: Readonly<Record<Mode, readonly string[]>> = {
  light: ["#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"],
  dark: ["#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"],
};

/**
 * The chart colours for a mode: the accent, then {@link CHART_COLORS}, or the `host`'s where an
 * embedding app gives them, with any the person chose in place slot by slot (an empty slot keeps
 * the default).
 */
export function chartColors(
  mode: Mode,
  accent: string,
  chosen: readonly (string | null)[] = [],
  host: readonly string[] = [],
): string[] {
  const defaults = [accent, ...CHART_COLORS[mode]].map((color, i) => host[i] ?? color);
  return defaults.map((color, i) => {
    const pick = chosen[i];
    if (!pick) return color;
    try {
      return normalizeHex(pick);
    } catch {
      return color;
    }
  });
}

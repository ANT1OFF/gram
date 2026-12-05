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

/** Ready-made sets of the eight series colours, picked in Settings → Appearance → Chart colours. */
export const CHART_TEMPLATES: readonly { name: string; hint: string; colors: readonly string[] }[] =
  [
    {
      name: "Colour-blind safe",
      hint: "Okabe and Ito's eight, told apart with any colour vision.",
      colors: [
        "#0072b2",
        "#e69f00",
        "#009e73",
        "#cc79a7",
        "#56b4e9",
        "#d55e00",
        "#f0e442",
        "#999999",
      ],
    },
    {
      name: "Classic",
      hint: "Tableau's ten, the first eight: balanced and familiar.",
      colors: [
        "#4e79a7",
        "#f28e2b",
        "#e15759",
        "#76b7b2",
        "#59a14f",
        "#edc948",
        "#b07aa1",
        "#ff9da7",
      ],
    },
    {
      name: "Vivid",
      hint: "Saturated and bright, for dashboards read at a glance.",
      colors: [
        "#2563eb",
        "#f97316",
        "#10b981",
        "#e11d48",
        "#8b5cf6",
        "#f59e0b",
        "#06b6d4",
        "#84cc16",
      ],
    },
    {
      name: "Soft",
      hint: "ColorBrewer's Set2: gentle, best on dark or over a gradient.",
      colors: [
        "#66c2a5",
        "#fc8d62",
        "#8da0cb",
        "#e78ac3",
        "#a6d854",
        "#ffd92f",
        "#e5c494",
        "#b3b3b3",
      ],
    },
    {
      name: "Nordic",
      hint: "Cool and muted, after Nord: calm beside a quiet palette.",
      colors: [
        "#5e81ac",
        "#d08770",
        "#a3be8c",
        "#b48ead",
        "#ebcb8b",
        "#88c0d0",
        "#bf616a",
        "#8fbcbb",
      ],
    },
    {
      name: "Ink",
      hint: "Deep and print-like, for light mode and paper looks.",
      colors: [
        "#1f3a5f",
        "#b3541e",
        "#2e6f40",
        "#8e3b74",
        "#a8820a",
        "#2a7f8f",
        "#9b2d30",
        "#5b5f97",
      ],
    },
  ];

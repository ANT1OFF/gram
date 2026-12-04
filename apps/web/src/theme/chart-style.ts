import { chartColors, derivePalette, type Palette } from "@gram/themes";

import { parseChartColors } from "./theme";

/**
 * The chart colours the person chose, over the palette's own and an embedding app's: only the
 * slots they set, so the rest keep following those (slot 1 the accent).
 */
export function chartCss(palette: Palette | undefined, stored: string | undefined): string {
  const chosen = parseChartColors(stored);
  if (!palette || !chosen.some(Boolean)) return "";
  const colors = chartColors(palette.mode, derivePalette(palette).colors.accent, chosen);
  const set = colors.flatMap((color, i) => (chosen[i] ? [` --chart-${i + 1}: ${color};`] : []));
  return `:root[data-palette][data-mode] {${set.join("")} }`;
}

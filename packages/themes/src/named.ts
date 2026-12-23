import { ACCENT_SEPARATOR, isAccentId, withAccent } from "./accents.ts";
import { derivePalette, type Mode, type Palette, type SemanticColors } from "./palette.ts";
import { DEFAULT_PALETTE_ID, PRESET_PALETTES } from "./presets.ts";

const PRESETS: readonly Palette[] = PRESET_PALETTES;

const defaultFor = (mode: Mode): Palette => {
  const first = PRESETS.find((palette) => palette.id === DEFAULT_PALETTE_ID) ?? PRESETS[0]!;
  if (first.mode === mode) return first;
  return PRESETS.find((palette) => palette.id === first.pairId) ?? first;
};

const named = (id: unknown): Palette | undefined => {
  if (typeof id !== "string") return undefined;
  const [base, accent, ...rest] = id.split(ACCENT_SEPARATOR);
  const palette = PRESETS.find((each) => each.id === base);
  if (palette === undefined || rest.length > 0) return undefined;
  if (accent === undefined) return palette;
  return isAccentId(accent) ? withAccent(palette, accent) : undefined;
};

/**
 * The colours for something drawn outside a page, in the palette the page says it shows
 * (`data-palette`, `data-mode`), which isn't trusted: it only names one of the presets, never a
 * colour, so nothing it says can make text unreadable. A palette of the person's own, or any other
 * name, gives the default for the mode, or for `dark` without one.
 */
export const colorsNamed = (palette: unknown, mode: unknown, dark: boolean): SemanticColors => {
  const shown: Mode = mode === "dark" || mode === "light" ? mode : dark ? "dark" : "light";
  return derivePalette(named(palette) ?? defaultFor(shown)).colors;
};

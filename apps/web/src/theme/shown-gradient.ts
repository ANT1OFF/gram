import { DEFAULT_GRADIENT_TEXTURE, GRADIENT_CARDS, type Palette } from "@gram/themes";

import { gradientFor, showGradient, type ShownGradient } from "./backdrop-gradient";
import { parseGradientColors, type ThemePrefs } from "./theme";

/** The gradient as the person's choices draw it over `palette`, or undefined with none on. */
export function shownGradientFor(
  prefs: ThemePrefs,
  palette: Palette | undefined,
): ShownGradient | undefined {
  const gradient = gradientFor(prefs.backdrop ?? "off", parseGradientColors(prefs.gradientColors));
  if (!gradient || !palette) return undefined;
  return showGradient(
    palette,
    gradient,
    {
      depth: prefs.gradientDepth ?? "auto",
      match: prefs.gradientMatch ?? true,
      texture: prefs.gradientTexture ?? DEFAULT_GRADIENT_TEXTURE,
      cards: prefs.gradientCards ?? GRADIENT_CARDS.default,
    },
    prefs.accent !== undefined && prefs.accent !== "palette",
  );
}

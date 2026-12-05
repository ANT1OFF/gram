import {
  ACCENT_SEPARATOR,
  DEFAULT_GRADIENT_TEXTURE,
  GRADIENT_CARDS,
  isAccentId,
  isGradientId,
  isSceneId,
  paletteCss,
  withAccent,
  type Palette,
} from "@gram/themes";

import type { syncGradient } from "./backdrop-gradient";
import type { syncScene } from "./backdrop-scene";
import { parseGradientColors, type ThemeAttributes, type ThemePrefs } from "./theme";

const STYLE_ID = "gram-look";
const CHART_STYLE_ID = "gram-chart-colors";
const SURFACE_STYLE_ID = "gram-surface-styles";

/** The person's choices for a gradient and for chart colours, beside the theme's attributes. */
export type LookChoices = Pick<
  ThemePrefs,
  | "gradientDepth"
  | "gradientMatch"
  | "gradientCards"
  | "gradientTexture"
  | "gradientColors"
  | "chartColors"
  | "surfaceStyles"
>;

/** The palette `attrs` render, the accent laid over it where the id names one. */
export function renderedPalette(
  attrs: Pick<ThemeAttributes, "data-palette">,
  palettes: readonly Palette[],
): Palette | undefined {
  const [base, accent] = attrs["data-palette"].split(ACCENT_SEPARATOR);
  const palette = palettes.find((p) => p.id === base);
  if (!palette) return undefined;
  return isAccentId(accent) ? withAccent(palette, accent) : palette;
}

/** The accented palette's block, empty with no accent. */
export function accentCss(
  attrs: Pick<ThemeAttributes, "data-palette">,
  palettes: readonly Palette[],
): string {
  const palette = renderedPalette(attrs, palettes);
  return palette?.id.includes(ACCENT_SEPARATOR) ? paletteCss(palette) : "";
}

const latestChartColors = new WeakMap<Document, string | undefined>();
const latestSurfaceStyles = new WeakMap<Document, string | undefined>();

function writeStyle(doc: Document, id: string, css: string) {
  let style = doc.getElementById(id);
  if (css) {
    if (!style) {
      style = doc.createElement("style");
      style.id = id;
      doc.head.append(style);
    }
    if (style.textContent !== css) style.textContent = css;
  } else style?.remove();
}

/** Writes the accent's stylesheet, the chart colours, and the background and its levels. */
export function syncLookStyle(
  doc: Document,
  attrs: Pick<ThemeAttributes, "data-palette" | "data-backdrop" | "data-surfaces" | "data-mode">,
  palettes: readonly Palette[],
  choices: LookChoices = {},
): void {
  writeStyle(doc, STYLE_ID, accentCss(attrs, palettes));
  const palette = renderedPalette(attrs, palettes);
  const charts = choices.chartColors;
  latestChartColors.set(doc, charts);
  if (charts)
    void import("./chart-style").then((loaded) => {
      if (latestChartColors.get(doc) === charts)
        writeStyle(doc, CHART_STYLE_ID, loaded.chartCss(palette, charts));
    });
  else writeStyle(doc, CHART_STYLE_ID, "");
  const styles = choices.surfaceStyles;
  latestSurfaceStyles.set(doc, styles);
  if (styles)
    void Promise.all([import("./surface-style"), import("./backdrop-gradient")]).then(
      ([loaded, gradients]) => {
        if (latestSurfaceStyles.get(doc) !== styles) return;
        const backdrop = attrs["data-backdrop"];
        const gradient = gradients.gradientFor(
          backdrop,
          parseGradientColors(choices.gradientColors),
        );
        const shown =
          gradient && palette
            ? gradients.showGradient(
                palette,
                gradient,
                {
                  depth: choices.gradientDepth ?? "auto",
                  match: choices.gradientMatch ?? true,
                  texture: choices.gradientTexture ?? DEFAULT_GRADIENT_TEXTURE,
                  cards: choices.gradientCards ?? GRADIENT_CARDS.default,
                },
                attrs["data-palette"].includes(ACCENT_SEPARATOR),
              )
            : undefined;
        writeStyle(doc, SURFACE_STYLE_ID, loaded.surfaceCss(palette, styles, shown));
      },
    );
  else writeStyle(doc, SURFACE_STYLE_ID, "");

  const scene = attrs["data-backdrop"];
  const asked = () => doc.documentElement.getAttribute("data-backdrop") ?? scene;
  if (isSceneId(scene)) {
    const draw = (sync: typeof syncScene) =>
      sync(
        doc,
        asked() === scene ? palette : undefined,
        scene,
        attrs["data-surfaces"],
        attrs["data-mode"],
      );
    void import("./backdrop-scene").then((loaded) => draw(loaded.syncScene));
  } else if (isGradientId(scene) || scene === "custom") {
    void import("./backdrop-gradient").then((loaded) => {
      const sync: typeof syncGradient = loaded.syncGradient;
      sync(
        doc,
        asked() === scene ? palette : undefined,
        scene,
        loaded.gradientFor(scene, parseGradientColors(choices.gradientColors)),
        {
          depth: choices.gradientDepth ?? "auto",
          match: choices.gradientMatch ?? true,
          texture: choices.gradientTexture ?? DEFAULT_GRADIENT_TEXTURE,
          cards: choices.gradientCards ?? GRADIENT_CARDS.default,
        },
        attrs["data-surfaces"],
        attrs["data-palette"].includes(ACCENT_SEPARATOR),
      );
    });
  } else {
    doc.getElementById("gram-backdrop")?.remove();
    doc.getElementById("gram-backdrop-style")?.remove();
  }
}

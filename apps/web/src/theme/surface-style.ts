import {
  derivePalette,
  ensureContrast,
  hexToOklch,
  luminance,
  oklchToHex,
  type Mode,
  type Palette,
} from "@gram/themes";

import type { ShownGradient } from "./backdrop-gradient";
import {
  parseSurfaceStyles,
  SURFACE_PARTS,
  surfacesTuned,
  type SurfacePart,
  type SurfaceStyle,
  type SurfaceStyles,
} from "./theme";

const SELECTOR: Record<SurfacePart, string> = {
  card: ':is(.bg-card, [data-surface="card"])',
  sidebar: ':is(.bg-sidebar, [data-surface="settings-nav"])',
  topbar: '[data-surface="titlebar"]',
};

const FILL: Record<SurfacePart, "surface-1" | "surface-3"> = {
  card: "surface-3",
  sidebar: "surface-1",
  topbar: "surface-1",
};

const LIGHT_ENOUGH_FOR_DARK_TEXT = 0.2;

const rgba = (hex: string, alpha: number) => {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  return alpha >= 1 ? hex : `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

/** Text that reads on `fill`, from the palette's own, moved only as far as it has to. */
export function textOn(fill: string, palette: Palette) {
  const { colors } = derivePalette(palette);
  const way = luminance(fill) > LIGHT_ENOUGH_FOR_DARK_TEXT ? "darker" : "lighter";
  const fg = ensureContrast(colors.fg, [fill], 7, way);
  return {
    fg,
    muted: ensureContrast(colors["fg-muted"], [fill], 4.5, way),
    subtle: ensureContrast(colors["fg-subtle"], [fill], 3, way),
    border: rgba(fg, 0.16),
  };
}

function partCss(part: SurfacePart, style: SurfaceStyle, palette: Palette): string {
  const { colors } = derivePalette(palette);
  const rules: string[] = [];
  if (style.color !== undefined || style.opacity !== undefined) {
    const fill = style.color ?? colors[FILL[part]];
    rules.push(
      `background-color: ${rgba(fill, (style.opacity ?? 100) / 100)} !important;`,
      "background-image: none !important;",
    );
  }
  if (style.color !== undefined) {
    const text = textOn(style.color, palette);
    rules.push(
      `--fg: ${text.fg};`,
      `--fg-muted: ${text.muted};`,
      `--fg-subtle: ${text.subtle};`,
      `--sidebar-fg: ${text.fg};`,
      `--border-subtle: ${text.border};`,
      `color: ${text.fg};`,
    );
  }
  if (style.blur !== undefined) {
    const filter = `blur(${style.blur}px) saturate(1.4)`;
    rules.push(
      `-webkit-backdrop-filter: ${filter} !important;`,
      `backdrop-filter: ${filter} !important;`,
    );
  }
  return rules.length
    ? `:root[data-palette][data-mode] ${SELECTOR[part]} { ${rules.join(" ")} }`
    : "";
}

const tint = (stop: string, surface: string, most: number) => {
  const hue = hexToOklch(stop);
  const base = hexToOklch(surface);
  return oklchToHex({ l: base.l, c: Math.min(hue.c * 0.6, most), h: hue.h });
};

/**
 * The parts' look tuned to a gradient as drawn in its mode: the sidebar and the top bar take the
 * hue of the gradient's top, cards the hue of its middle, each at the palette's own lightness for
 * that surface, so they belong to the gradient without fighting its text; then an opacity and a
 * blur per mode, and cards never less solid than their text needs over this gradient.
 */
export function tunedSurfaces(shown: ShownGradient): Required<SurfaceStyles> {
  const { colors } = derivePalette(shown.palette);
  const stops = shown.gradient.layers.at(-1)?.stops ?? [];
  const top = stops[0]?.[1] ?? colors["surface-1"];
  const middle = stops[Math.floor(stops.length / 2)]?.[1] ?? top;
  const levels = TUNED_LEVELS[shown.palette.mode];
  return {
    sidebar: {
      color: tint(top, colors["surface-1"], 0.06),
      opacity: levels.sidebar,
      blur: 24,
    },
    topbar: { color: tint(top, colors["surface-1"], 0.06), opacity: levels.topbar, blur: 20 },
    card: {
      color: tint(middle, colors["surface-3"], 0.035),
      opacity: Math.max(shown.cardsFloor, levels.card),
      blur: 16,
    },
  };
}

const TUNED_LEVELS: Record<Mode, Record<SurfacePart, number>> = {
  light: { sidebar: 70, topbar: 58, card: 86 },
  dark: { sidebar: 76, topbar: 64, card: 90 },
};

/** What each part shows: the tuned set when asked and a gradient is on, under the person's own. */
export function effectiveSurfaces(
  stored: string | undefined,
  shown: ShownGradient | undefined,
): SurfaceStyles {
  const own = parseSurfaceStyles(stored);
  if (!shown || !surfacesTuned(stored)) return own;
  const tuned = tunedSurfaces(shown);
  return Object.fromEntries(SURFACE_PARTS.map((part) => [part, { ...tuned[part], ...own[part] }]));
}

/** The colour, opacity and blur the person gave cards, the sidebar and the top bar. */
export function surfaceCss(
  palette: Palette | undefined,
  stored: string | undefined,
  shown?: ShownGradient,
): string {
  const drawn = shown?.palette ?? palette;
  if (!drawn) return "";
  const styles = effectiveSurfaces(stored, shown);
  return SURFACE_PARTS.flatMap((part) => {
    const style = styles[part];
    const css = style ? partCss(part, style, drawn) : "";
    return css ? [css] : [];
  }).join("\n");
}

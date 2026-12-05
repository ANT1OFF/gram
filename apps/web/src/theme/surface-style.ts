import { composite, derivePalette, ensureContrast, luminance, type Palette } from "@gram/themes";

import type { ShownGradient } from "./backdrop-gradient";
import { lookById, type LookGround } from "./surface-looks";
import {
  parseSurfaceStyles,
  SURFACE_PARTS,
  surfaceLook,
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

/** Coloured text a part shows (status, links, errors), read at 4.5:1 on what it shows. */
const STATUS_TEXT = [
  "status-needs",
  "status-working",
  "status-idle",
  "danger-text",
  "success-text",
  "warning-text",
  "info-text",
  "accent-text",
  "merged",
] as const;
/** Coloured marks (dots, bars), read at 3:1. */
const STATUS_MARKS = ["status-needs-mark", "danger", "success", "warning", "info"] as const;

/**
 * The palette's status colours moved until they read on `fill`: a dark sidebar in light mode
 * would otherwise keep light mode's dark amber and red.
 */
function statusOn(fill: string, palette: Palette): string[] {
  const { colors } = derivePalette(palette);
  const way = luminance(fill) > LIGHT_ENOUGH_FOR_DARK_TEXT ? "darker" : "lighter";
  return [
    ...STATUS_TEXT.map((key) => `--${key}: ${ensureContrast(colors[key], [fill], 4.5, way)};`),
    ...STATUS_MARKS.map((key) => `--${key}: ${ensureContrast(colors[key], [fill], 3, way)};`),
  ];
}

function partCss(part: SurfacePart, style: SurfaceStyle, palette: Palette, behind: string): string {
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
    const seen = composite(style.color, (style.opacity ?? 100) / 100, behind);
    const text = textOn(seen, palette);
    rules.push(...statusOn(seen, palette));
    rules.push(
      `--fg: ${text.fg};`,
      `--fg-muted: ${text.muted};`,
      `--fg-subtle: ${text.subtle};`,
      `--sidebar-fg: ${text.fg};`,
      `--border-subtle: ${text.border};`,
      `--surface-hover: ${rgba(text.fg, 0.1)};`,
      `--surface-fill: ${rgba(text.fg, 0.06)};`,
      `--sidebar-row-hover: ${rgba(text.fg, 0.08)};`,
      `--sidebar-row-active: ${rgba(text.fg, 0.14)};`,
      `--sidebar-block-bg: ${rgba(text.fg, 0.06)};`,
      `--sidebar-block-border: ${text.border};`,
      `--sidebar-divider: ${text.border};`,
      `--sidebar-icon: ${text.muted};`,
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

/** What the looks are drawn from: the drawn palette's surfaces and what is behind each part. */
export function lookGround(
  palette: Palette,
  shown: Pick<ShownGradient, "gradient" | "palette"> | undefined,
): LookGround {
  const { colors } = derivePalette(shown?.palette ?? palette);
  const stops = shown?.gradient.layers.at(-1)?.stops ?? [];
  const top = stops[0]?.[1] ?? colors["surface-2"];
  const middle = stops[Math.floor(stops.length / 2)]?.[1] ?? top;
  return {
    mode: (shown?.palette ?? palette).mode,
    surface1: colors["surface-1"],
    surface2: colors["surface-2"],
    surface3: colors["surface-3"],
    top,
    middle,
  };
}

const BEHIND: Record<SurfacePart, "top" | "middle"> = {
  card: "middle",
  sidebar: "top",
  topbar: "top",
};

/**
 * What each part shows: the chosen look worked out for this palette and gradient, cards never
 * less solid than their text needs over it, under the person's own values.
 */
export function effectiveSurfaces(
  stored: string | undefined,
  palette: Palette | undefined,
  shown: ShownGradient | undefined,
): SurfaceStyles {
  const own = parseSurfaceStyles(stored);
  const look = lookById(surfaceLook(stored));
  if (!look || !palette) return barsAlike(own);
  const made = look.make(lookGround(palette, shown));
  const floor = shown?.cardsFloor ?? 0;
  made.card = { ...made.card, opacity: Math.max(floor, made.card.opacity ?? 100) };
  return barsAlike(
    Object.fromEntries(SURFACE_PARTS.map((part) => [part, { ...made[part], ...own[part] }])),
  );
}

/** The top bar looks as the sidebar does: one setting for both bars. */
const barsAlike = (styles: SurfaceStyles): SurfaceStyles =>
  styles.sidebar ? { ...styles, topbar: styles.sidebar } : styles;

/** The colour, opacity and blur the person gave cards, the sidebar and the top bar. */
export function surfaceCss(
  palette: Palette | undefined,
  stored: string | undefined,
  shown?: ShownGradient,
): string {
  const drawn = shown?.palette ?? palette;
  if (!drawn) return "";
  const styles = effectiveSurfaces(stored, drawn, shown);
  const ground = lookGround(drawn, shown);
  return SURFACE_PARTS.flatMap((part) => {
    const style = styles[part];
    const css = style ? partCss(part, style, drawn, ground[BEHIND[part]]) : "";
    return css ? [css] : [];
  }).join("\n");
}

import {
  customGradient,
  derivePalette,
  GRADIENTS,
  gradientAt,
  gradientCss,
  gradientPixels,
  isGradientId,
  paletteCss,
  pixelLevels,
  readableDepth,
  SURFACES_IDS,
  withGradient,
  type CustomGradient,
  type Gradient,
  type Palette,
} from "@gram/themes";

import { oneOf } from "@/lib/one-of";

const STYLE_ID = "gram-backdrop-style";
const LAYER_ID = "gram-backdrop";

const GREY_GRAIN_AGAINST_BANDING = `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='240' height='240'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 0.5 0 0 0 0 0.5 0 0 0 0 0.5 0 0 0 0.1 0'/></filter><rect width='100%25' height='100%25' filter='url(%23n)'/></svg>") 0 0 / 240px 240px`;

const rgba = (hex: string, alpha: number) => {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  return alpha >= 1 ? hex : `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

/** The gradient `backdrop` names: a preset, or the person's own when it is `custom`. */
export function gradientFor(backdrop: string, custom: CustomGradient | undefined) {
  if (backdrop === "custom") return custom ? customGradient(custom) : undefined;
  return isGradientId(backdrop) ? GRADIENTS.find((one) => one.id === backdrop) : undefined;
}

export interface GradientLook {
  /** 0 to 100, or `auto`: the deepest at which the palette's text reads on the gradient unwashed. */
  readonly depth: number | "auto";
  /** Lean the page, surfaces and accent toward the gradient. */
  readonly match: boolean;
}

export interface ShownGradient {
  readonly gradient: Gradient;
  /** The depth drawn, 0..1. */
  readonly depth: number;
  /** The deepest the palette's text reads on unwashed, 0..1. */
  readonly readable: number;
  /** The palette as drawn: leaned toward the gradient when `match` is on. */
  readonly palette: Palette;
  readonly matched: boolean;
}

/** What `gradient` looks like over `palette` with `look`: its depth, its stops and the palette. */
export function showGradient(
  palette: Palette,
  gradient: Gradient,
  look: GradientLook,
  accented: boolean,
): ShownGradient {
  const { colors } = derivePalette(palette);
  const readable = readableDepth(gradient, palette.mode, [colors.fg, colors["fg-muted"]]);
  const depth = look.depth === "auto" ? readable : look.depth / 100;
  const shown = gradientAt(gradient, palette.mode, depth);
  if (!look.match) return { gradient: shown, depth, readable, palette, matched: false };
  const leaned = withGradient(palette, shown);
  return {
    gradient: shown,
    depth,
    readable,
    matched: true,
    palette: accented
      ? {
          ...leaned,
          seeds: { ...leaned.seeds, accent: palette.seeds.accent, accent2: palette.seeds.accent2 },
        }
      : leaned,
  };
}

/** The palette, the levels over the gradient and the gradient itself, as one stylesheet. */
export function gradientStyle(scene: string, shown: ShownGradient, surfaces: string): string {
  const level = oneOf(SURFACES_IDS, surfaces) ?? "solid";
  const { colors } = derivePalette(shown.palette);
  const { scrim, alpha } = pixelLevels(colors, gradientPixels(shown.gradient), 0, level);
  const leaned = shown.matched ? paletteCss(shown.palette, { within: { backdrop: scene } }) : "";
  return (
    leaned +
    `:root[data-backdrop="${scene}"] {` +
    ` --thread-bg: transparent;` +
    ` --surface-3: ${rgba(colors["surface-3"], alpha)};` +
    ` --surface-alpha: ${alpha};` +
    ` --backdrop-scrim: ${rgba(colors["surface-2"], scrim)}; }` +
    `#${LAYER_ID} { background: ${GREY_GRAIN_AGAINST_BANDING}, ${gradientCss(shown.gradient)}; }`
  );
}

/** Draws the gradient and its levels, or takes them away when there is none. */
export function syncGradient(
  doc: Document,
  palette: Palette | undefined,
  scene: string,
  gradient: Gradient | undefined,
  look: GradientLook,
  surfaces: string,
  accented: boolean,
): void {
  let style = doc.getElementById(STYLE_ID);
  let layer = doc.getElementById(LAYER_ID);
  if (!palette || !gradient) {
    style?.remove();
    layer?.remove();
    return;
  }
  const css = gradientStyle(scene, showGradient(palette, gradient, look, accented), surfaces);
  if (!style) {
    style = doc.createElement("style");
    style.id = STYLE_ID;
    doc.head.append(style);
  }
  if (style.textContent !== css) style.textContent = css;
  if (!layer) {
    layer = doc.createElement("div");
    layer.id = LAYER_ID;
    layer.setAttribute("aria-hidden", "true");
    doc.body.prepend(layer);
  }
  if (layer.dataset["scene"] !== scene) {
    layer.dataset["scene"] = scene;
    layer.replaceChildren();
  }
}

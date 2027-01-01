import {
  arcPixels,
  arcSvg,
  CONTRAST_TARGETS,
  customGradient,
  derivePalette,
  ensureContrast,
  GRADIENTS,
  gradientAt,
  gradientCss,
  gradientPixels,
  liftedForPageText,
  surfaceFollowing,
  isGradientId,
  paletteCss,
  quietArc,
  readableDepth,
  leastSurfaceAlpha,
  GRADIENT_CARDS,
  SURFACES_IDS,
  withGradient,
  withTextOnArc,
  type CustomGradient,
  type Gradient,
  type GradientTexture,
  type Palette,
} from "@gram/themes";

import { oneOf } from "@/lib/one-of";

const STYLE_ID = "gram-backdrop-style";
const LAYER_ID = "gram-backdrop";

const svg = (size: number, body: string) =>
  `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='${size}' height='${size}'>${body}</svg>") 0 0 / ${size}px ${size}px`;

const GRAIN = svg(
  240,
  "<filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 0.5 0 0 0 0 0.5 0 0 0 0 0.5 0 0 0 0.1 0'/></filter><rect width='100%25' height='100%25' filter='url(%23n)'/>",
);
const FAINT_GRAIN = svg(
  240,
  "<filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 0.5 0 0 0 0 0.5 0 0 0 0 0.5 0 0 0 0.05 0'/></filter><rect width='100%25' height='100%25' filter='url(%23n)'/>",
);
const STIPPLE = svg(
  36,
  [
    [3, 5, 1],
    [14, 2, 0],
    [25, 8, 1],
    [33, 20, 0],
    [8, 17, 0],
    [19, 14, 1],
    [29, 29, 1],
    [5, 30, 1],
    [16, 26, 0],
    [23, 21, 0],
    [11, 9, 1],
    [31, 3, 0],
  ]
    .map(
      ([x, y, light]) =>
        `<circle cx='${x}' cy='${y}' r='.9' fill='${light ? "white" : "black"}' fill-opacity='${light ? 0.16 : 0.1}'/>`,
    )
    .join(""),
);
const LIGHT_THREAD = "rgba(255, 255, 255, 0.07)";
const DARK_THREAD = "rgba(0, 0, 0, 0.05)";
const threads = (angle: number, pitch: number) =>
  `repeating-linear-gradient(${angle}deg, ${LIGHT_THREAD} 0 1px, transparent 1px ${pitch}px, ${DARK_THREAD} ${pitch}px ${pitch + 1}px, transparent ${pitch + 1}px ${pitch * 2}px)`;

/** What each texture lays over the gradient, as CSS background layers; none for `smooth`. */
export const TEXTURE_LAYERS: Readonly<Record<GradientTexture, readonly string[]>> = {
  smooth: [],
  grain: [GRAIN],
  stipple: [STIPPLE, FAINT_GRAIN],
  lines: [threads(90, 4), FAINT_GRAIN],
  linen: [threads(0, 3), threads(90, 9), FAINT_GRAIN],
};

const TEXTURE_OF_AN_ARC_NOT_GIVEN_ONE: GradientTexture = "grain";
const layersOver = ({ arc, texture }: ShownGradient) =>
  TEXTURE_LAYERS[arc && texture === "smooth" ? TEXTURE_OF_AN_ARC_NOT_GIVEN_ONE : texture];

const THIN_CHROME_VEIL_SO_THE_WINDOW_IS_ONE_FIELD = { solid: 1, frosted: 0.4, clear: 0.2 } as const;

const CARD_LIFT_SHADOW = {
  light: "0 1px 2px rgb(0 0 0 / 0.08), 0 10px 28px -10px rgb(0 0 0 / 0.28)",
  dark: "0 2px 6px rgb(0 0 0 / 0.22), 0 16px 40px -10px rgb(0 0 0 / 0.5)",
} as const;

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
  /** What is laid over the gradient. */
  readonly texture: GradientTexture;
  /** How solid cards are over the gradient, in percent (`GRADIENT_CARDS`). */
  readonly cards: number;
}

export interface ShownGradient {
  readonly gradient: Gradient;
  /** The same gradient at depth 0, where text always reads: what a too-dark stop gives way to. */
  readonly calm: Gradient;
  /** The depth drawn, 0..1. */
  readonly depth: number;
  /** The deepest the palette's text reads on unwashed, 0..1. */
  readonly readable: number;
  /** The palette as drawn: leaned toward the gradient when `match` is on. */
  readonly palette: Palette;
  readonly matched: boolean;
  readonly texture: GradientTexture;
  /** How solid cards are asked to be, in percent. */
  readonly cards: number;
  /** The least solid, in percent, at which text on a card still reads over this gradient. */
  readonly cardsFloor: number;
  /** How much of the gradient's arc shows (0..1), when it has one. */
  readonly arc?: {
    /** Where text sits right on the page. */
    readonly quiet: number;
    /** On a page that keeps its text on cards (`data-backdrop-open`). */
    readonly open: number;
  };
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
  const { texture, cards } = look;
  const calm = gradientAt(gradient, palette.mode, 0);
  const matched = look.match ? withGradient(palette, shown) : palette;
  const leaned = look.match && gradient.arc ? withTextOnArc(matched, shown) : matched;
  const drawnPalette =
    look.match && accented
      ? {
          ...leaned,
          seeds: { ...leaned.seeds, accent: palette.seeds.accent, accent2: palette.seeds.accent2 },
        }
      : leaned;
  const drawnColors = derivePalette(drawnPalette).colors;
  const eased = liftedForPageText(shown, calm, {
    main: drawnColors.fg,
    quiet: drawnColors["fg-muted"],
  });
  const strength = look.depth === "auto" ? 1 : depth;
  const arc = gradient.arc && {
    quiet: quietArc(eased, [drawnColors.fg, drawnColors["fg-muted"]]) * strength,
    open: strength,
  };
  const behindCards = [...gradientPixels(eased), ...(arc ? arcPixels(eased, arc.open) : [])];
  const cardsFloor = Math.ceil(
    leastSurfaceAlpha(drawnColors, behindCards, GRADIENT_CARDS.least / 100) * 100,
  );
  return {
    gradient: shown,
    calm,
    depth,
    readable,
    palette: drawnPalette,
    matched: look.match,
    texture,
    cards,
    cardsFloor,
    ...(arc ? { arc } : {}),
  };
}

/**
 * The palette, the surfaces over the gradient and the gradient itself, as one stylesheet. The
 * gradient is never washed with the page colour. Past the depth page text reads on, only the
 * stops that text cannot be read on give way, toward their own hue (`liftedForPageText`). The
 * sidebar, the title bar and panels follow the gradient stop by stop as a thin veil
 * (`--chrome-follow`), so text on them reads as page text does. A card is one even colour with a
 * shadow under it, as solid as the person asks (`cards`) and never less than its text needs.
 */
export function gradientStyle(scene: string, shown: ShownGradient, surfaces: string): string {
  const level = oneOf(SURFACES_IDS, surfaces) ?? "solid";
  const { colors } = derivePalette(shown.palette);
  const drawn = liftedForPageText(shown.gradient, shown.calm, {
    main: colors.fg,
    quiet: colors["fg-muted"],
  });
  const alpha = Math.max(shown.cards / 100, shown.cardsFloor / 100);
  const lift = CARD_LIFT_SHADOW[shown.palette.mode];
  const chrome = surfaceFollowing(
    drawn,
    colors["surface-1"],
    Math.max(
      THIN_CHROME_VEIL_SO_THE_WINDOW_IS_ONE_FIELD[level],
      shown.arc ? shown.cardsFloor / 100 : 0,
    ),
  );
  const leaned = shown.matched ? paletteCss(shown.palette, { within: { backdrop: scene } }) : "";
  const layers = [...layersOver(shown), gradientCss(drawn)];
  const ground = drawn.layers.at(-1)!.stops.at(-1)![1];
  return (
    leaned +
    `:root[data-backdrop="${scene}"] {` +
    ` --thread-bg: transparent;` +
    ` --surface-3: ${rgba(colors["surface-3"], alpha)};` +
    ` --surface-alpha: ${alpha};` +
    ` --chrome-bg: transparent;` +
    ` --chrome-follow: ${gradientCss(chrome)}; }` +
    `:root[data-backdrop="${scene}"] :is([data-surface="card"], .bg-card) { box-shadow: ${lift}; }` +
    `#${LAYER_ID} { background: ${layers.join(", ")}; }` +
    (shown.arc
      ? arcStrengthAndGlowBehindWordsOffCards(scene, shown.arc, ground) +
        colouredTextReadOnTheQuietArc(scene, shown.palette, arcPixels(drawn, shown.arc.quiet))
      : "")
  );
}

const COLOURED_TEXT = [
  "fg-subtle",
  "accent-text",
  "danger-text",
  "success-text",
  "warning-text",
  "info-text",
  "status-needs",
  "status-working",
  "status-idle",
  "merged",
] as const;

function colouredTextReadOnTheQuietArc(
  scene: string,
  palette: Palette,
  pixels: readonly string[],
): string {
  const way = palette.mode === "light" ? "darker" : "lighter";
  return (["standard", "more"] as const)
    .map((contrast) => {
      const { colors } = derivePalette(palette, contrast);
      const { text } = CONTRAST_TARGETS[contrast];
      const more = contrast === "more" ? '[data-contrast="more"]' : ':not([data-contrast="more"])';
      const vars = COLOURED_TEXT.map(
        (key) => `--${key}: ${ensureContrast(colors[key], pixels, text, way)};`,
      );
      return `:root[data-backdrop="${scene}"][data-palette]${more} { ${vars.join(" ")} }`;
    })
    .join("");
}

const PAGE_WITH_TEXT_ON_CARDS = "[data-backdrop-open]";

function arcStrengthAndGlowBehindWordsOffCards(
  scene: string,
  arc: NonNullable<ShownGradient["arc"]>,
  ground: string,
): string {
  const root = `:root[data-backdrop="${scene}"]`;
  const page = `${root} ${PAGE_WITH_TEXT_ON_CARDS}`;
  const glow = ["1px", "2px", "3px", "5px", "8px", "12px"].map((blur) => `0 0 ${blur} ${ground}`);
  const iconGlow = ["1px", "2px", "4px"].map((blur) => `drop-shadow(0 0 ${blur} ${ground})`);
  return (
    `#${LAYER_ID} { --arc: ${arc.quiet}; }` +
    `${root}:has(${PAGE_WITH_TEXT_ON_CARDS}) #${LAYER_ID} { --arc: ${arc.open}; }` +
    `${page} { text-shadow: ${glow.join(", ")}; --icon-glow: ${iconGlow.join(" ")}; }` +
    `${page} svg.lucide { filter: var(--icon-glow); }` +
    `${page} :is([data-surface], .bg-card, .bg-primary, .bg-secondary, .bg-destructive-tint, input, textarea) { text-shadow: none; --icon-glow: none; }`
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
  const shown = showGradient(palette, gradient, look, accented);
  const css = gradientStyle(scene, shown, surfaces);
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
  const key = shown.arc ? `${scene}:${palette.mode}` : scene;
  if (layer.dataset["scene"] !== key) {
    layer.dataset["scene"] = key;
    layer.innerHTML = shown.arc
      ? (["wide", "tall"] as const).map((shape) => arcSvg(palette.mode, shape, LAYER_ID)).join("")
      : "";
  }
}

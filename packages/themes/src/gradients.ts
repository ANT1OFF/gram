import { composite, contrastRatio, hexToOklch, mix, normalizeHex, oklchToHex } from "./color.ts";
import type { CustomGradient, GradientId } from "./gradient-ids.ts";
import type { Mode, Palette } from "./palette.ts";

/** One colour stop of a gradient layer: where it sits (0..100), its colour and its opacity. */
export type GradientStop = readonly [at: number, color: string, alpha: number];

/**
 * One layer of a gradient: a straight one at an angle, or an ellipse (its size and centre in
 * percent of the window). Layers are drawn first-on-top, as CSS stacks backgrounds.
 */
export type GradientLayer =
  | { readonly kind: "linear"; readonly angle: number; readonly stops: readonly GradientStop[] }
  | {
      readonly kind: "radial";
      readonly size: readonly [number, number];
      readonly at: readonly [number, number];
      readonly stops: readonly GradientStop[];
    };

export interface Gradient {
  readonly id: string;
  readonly name: string;
  /** The mode it was drawn for: at full depth in that mode it is drawn exactly as made. */
  readonly mode: Mode;
  readonly layers: readonly GradientLayer[];
  /** What it is drawn with in the other mode, for one whose colours change there and not only their lightness. */
  readonly twin?: readonly GradientLayer[];
  /** The colour the accent takes its hue from, when that is not the layers' most colourful stop. */
  readonly accent?: string;
  /**
   * An arc drawn over the layers (`arcSvg`). The layers alone are the ground page text sits on, so
   * the arc is faint there ({@link quietArc}) and at full strength only behind cards.
   */
  readonly arc?: boolean;
}

const linear = (angle: number, ...colors: string[]): GradientLayer => ({
  kind: "linear",
  angle,
  stops: colors.map((color, i) => [(i / (colors.length - 1)) * 100, color, 1] as const),
});

const GLOW_FALLOFF = [1, 0.6, 0.14, 0.01] as const;

const softPatchOfOneColour = (
  at: readonly [number, number],
  reach: number,
  color: string,
  alpha: number,
): GradientLayer => ({
  kind: "radial",
  size: [reach, reach * 1.6],
  at,
  stops: GLOW_FALLOFF.map(
    (share, i) => [(i / (GLOW_FALLOFF.length - 1)) * 100, color, alpha * share] as const,
  ),
});

/**
 * Gradients a person can put behind the app. Each is drawn for one mode and follows the other by
 * moving its stops' lightness only (see {@link gradientAt}), so a gradient keeps its colours in
 * light and in dark.
 */
export const GRADIENTS = [
  {
    id: "snow-country",
    name: "Snow country",
    mode: "light",
    layers: [
      linear(
        180,
        "#dee1e6",
        "#dce0e6",
        "#d6dce3",
        "#ced5dd",
        "#a8afb9",
        "#8b919d",
        "#727a86",
        "#4b525c",
        "#313740",
      ),
    ],
  },
  {
    id: "lantern-dusk",
    name: "Lantern dusk",
    mode: "light",
    layers: [
      linear(
        180,
        "#2e3953",
        "#4a4f68",
        "#716d83",
        "#92879a",
        "#c5b0a1",
        "#e9cfa2",
        "#d5bca8",
        "#b6a4a8",
        "#9d9ca4",
      ),
    ],
  },
  {
    id: "harbor-dawn",
    name: "Harbor dawn",
    mode: "dark",
    layers: [
      linear(
        180,
        "#162138",
        "#23324c",
        "#334864",
        "#4b5b75",
        "#70768a",
        "#918896",
        "#b29599",
        "#d7a8a2",
        "#e2b7ae",
      ),
    ],
  },
  {
    id: "tottori",
    name: "Tottori dunes",
    mode: "light",
    layers: [
      linear(
        180,
        "#1e3151",
        "#354c6d",
        "#526e93",
        "#758ea8",
        "#b6b9b5",
        "#dccdb1",
        "#d5b68d",
        "#c99961",
        "#b5814d",
      ),
    ],
  },
  {
    id: "deep-blue",
    name: "Deep blue",
    mode: "dark",
    layers: [
      {
        kind: "radial",
        size: [93.75, 150],
        at: [80, 90],
        stops: [
          [0, "#1f3a7a", 0.55],
          [33.3, "#1f3a7a", 0.334],
          [66.7, "#1f3a7a", 0.074],
          [100, "#1f3a7a", 0.006],
        ],
      },
      linear(180, "#08122b", "#0f1d42", "#162a5a"),
    ],
  },
  {
    id: "ink-blue",
    name: "Ink blue",
    mode: "dark",
    layers: [
      {
        kind: "radial",
        size: [75, 120],
        at: [15, 15],
        stops: [
          [0, "#1a2a55", 0.6],
          [33.3, "#1a2a55", 0.364],
          [66.7, "#1a2a55", 0.081],
          [100, "#1a2a55", 0.007],
        ],
      },
      linear(165, "#0a0f1e", "#0d1630", "#111d3d"),
    ],
  },
  {
    id: "midnight-harbor",
    name: "Midnight harbor",
    mode: "dark",
    layers: [
      {
        kind: "radial",
        size: [75, 120],
        at: [50, 105],
        stops: [
          [0, "#233a6b", 1],
          [50, "#12203f", 1],
          [100, "#08101f", 1],
        ],
      },
    ],
  },
  {
    id: "linen",
    name: "Linen",
    mode: "light",
    layers: [linear(125, "#f9f6f0", "#efeae0", "#e4dfd3")],
  },
  {
    id: "sandstone",
    name: "Sandstone",
    mode: "light",
    layers: [
      softPatchOfOneColour([80, 15], 60, "#fbf8f1", 0.8),
      linear(170, "#f7f3ea", "#ece4d4", "#e0d7c6"),
    ],
  },
  {
    id: "cream-gold",
    name: "Cream gold",
    mode: "light",
    layers: [
      softPatchOfOneColour([80, 85], 68, "#f6dfb4", 0.8),
      softPatchOfOneColour([15, 15], 60, "#fffaf0", 0.8),
      linear(180, "#fbf5e8", "#f6ecd6", "#f1e3c8"),
    ],
  },
  {
    id: "steel-night",
    name: "Steel night",
    mode: "dark",
    layers: [
      softPatchOfOneColour([20, 10], 60, "#3a4660", 0.5),
      linear(180, "#2b3342", "#1d2431", "#111620"),
    ],
  },
  {
    id: "indigo-dusk",
    name: "Indigo dusk",
    mode: "dark",
    layers: [
      softPatchOfOneColour([85, 15], 52, "#3a3380", 0.5),
      linear(140, "#0e0c2b", "#1a1747", "#2a2466"),
    ],
  },
  {
    id: "fuji-morning",
    name: "Fuji morning",
    mode: "light",
    layers: [
      linear(
        180,
        "#f9eee5",
        "#f6dacd",
        "#edc5b3",
        "#d7b4a8",
        "#c2bac1",
        "#a1acc1",
        "#8b9ab6",
        "#6a7a9b",
        "#53658b",
      ),
    ],
  },
  {
    id: "persimmon-haze",
    name: "Persimmon haze",
    mode: "light",
    layers: [
      linear(
        180,
        "#c6cad0",
        "#cdc4c4",
        "#d5bbb3",
        "#dab4a6",
        "#e0a68f",
        "#e3997b",
        "#e58b64",
        "#dd734c",
        "#d85f3a",
      ),
    ],
  },
  {
    id: "kyoto-dusk",
    name: "Kyoto dusk",
    mode: "dark",
    layers: [
      linear(
        180,
        "#101e3e",
        "#1c335c",
        "#294c81",
        "#3462a0",
        "#8c9fb3",
        "#d9d0b7",
        "#eecb9e",
        "#eda772",
        "#eb8548",
      ),
    ],
  },
  {
    id: "ember-arc",
    name: "Ember arc",
    mode: "light",
    accent: "#283f5c",
    arc: true,
    layers: [linear(180, "#e3d7c5", "#e0d3c0", "#ddcfbb")],
    twin: [linear(180, "#0f151e", "#10161f", "#121a26")],
  },
] as const satisfies readonly (Gradient & { readonly id: GradientId })[];

/** A person's gradient as layers; its mode is the one its colours are nearest to. */
export function customGradient(colors: CustomGradient): Gradient {
  const c = {
    top: normalizeHex(colors.top),
    middle: normalizeHex(colors.middle),
    bottom: normalizeHex(colors.bottom),
    glow: normalizeHex(colors.glow),
  };
  const lightness = [c.top, c.middle, c.bottom].map((color) => hexToOklch(color).l);
  return {
    id: "custom",
    name: "Your own",
    mode: lightness.reduce((a, b) => a + b, 0) / 3 >= 0.55 ? "light" : "dark",
    layers: [
      {
        kind: "radial",
        size: [70, 60],
        at: [88, 92],
        stops: [
          [0, c.glow, 0.85],
          [70, c.glow, 0],
        ],
      },
      linear(170, c.top, c.middle, c.bottom),
    ],
  };
}

/** A preset's colours as a starting point for a person's own: its top, middle, bottom and its most colourful stop. */
export function customFrom(gradient: Gradient): CustomGradient {
  const solid = gradient.layers.flatMap((layer) => layer.stops).filter(([, , a]) => a >= 0.5);
  const all = solid.length > 0 ? solid : gradient.layers.flatMap((layer) => layer.stops);
  const base = gradient.layers.at(-1)!.stops;
  const at = (t: number) => base[Math.round(t * (base.length - 1))]![1];
  const glow = all.toSorted((a, b) => hexToOklch(b[1]).c - hexToOklch(a[1]).c)[0]![1];
  return { top: at(0), middle: at(0.5), bottom: at(1), glow };
}

const DEPTH_ZERO_LIGHTNESS_BAND = {
  light: { edge: 0.975, width: 0.1 },
  dark: { edge: 0.15, width: 0.14 },
} as const;
const BAND_MAX_CHROMA = { light: 0.1, dark: 0.12 } as const;

const AUTO_DEPTH_TEXT_TARGET = { light: 4.5, dark: 6.5 } as const;
const DARK_YELLOW = { from: 60, to: 125, kept: 0.3 } as const;
const DARK_NEUTRAL_BELOW = 0.012;
const DARK_NEUTRAL_HUE_ALONE = 265;
const DARK_LEAST_CHROMA = 0.024;

function movedHue(mode: Mode, c: number, h: number, nearestHue: number | undefined) {
  if (mode === "light") return { c, h };
  if (c < DARK_NEUTRAL_BELOW)
    return { c: DARK_LEAST_CHROMA, h: nearestHue ?? DARK_NEUTRAL_HUE_ALONE };
  const yellow = h > DARK_YELLOW.from && h < DARK_YELLOW.to;
  return {
    c: Math.max(c, DARK_LEAST_CHROMA),
    h: yellow ? DARK_YELLOW.from + (h - DARK_YELLOW.from) * DARK_YELLOW.kept : h,
  };
}

function hueOfNearestColouredStop(stops: readonly GradientStop[], index: number) {
  for (let away = 1; away < stops.length; away++)
    for (const at of [index - away, index + away]) {
      const stop = stops[at];
      if (!stop) continue;
      const { c, h } = hexToOklch(stop[1]);
      if (c >= DARK_NEUTRAL_BELOW) return h;
    }
  return undefined;
}

/**
 * `gradient` for `mode` at `depth` (0..1): each stop keeps its hue and chroma and its place in the
 * gradient's order of lightness, and its lightness moves into the mode's band. Depth widens the
 * band back toward the original; at depth 1 in its own mode the gradient is exactly as made.
 */
export function gradientAt(gradient: Gradient, mode: Mode, depth: number): Gradient {
  const d = Math.min(1, Math.max(0, depth));
  const own = gradient.mode === mode;
  if (own && d >= 1) return gradient;
  if (!own && gradient.twin)
    return gradientAt({ ...gradient, mode, layers: gradient.twin, twin: gradient.layers }, mode, d);
  const ls = gradient.layers
    .flatMap((layer) => layer.stops)
    .filter(([, , alpha]) => alpha > 0.2)
    .map(([, color]) => hexToOklch(color).l);
  const lo = Math.min(...ls);
  const hi = Math.max(...ls);
  const span = Math.max(hi - lo, 0.001);
  const band = DEPTH_ZERO_LIGHTNESS_BAND[mode];
  const width = band.width + ((own ? span : Math.min(span, 0.45)) - band.width) * d;
  const edge = own ? band.edge + ((mode === "light" ? hi : lo) - band.edge) * d : band.edge;
  const move = (color: string, nearestHue: number | undefined) => {
    const { l, c, h } = hexToOklch(color);
    const t = Math.min(1, Math.max(0, (l - lo) / span));
    const lightness = mode === "light" ? edge - (1 - t) * width : edge + t * width;
    return oklchToHex({
      l: lightness,
      ...movedHue(mode, Math.min(c, BAND_MAX_CHROMA[mode]), h, nearestHue),
    });
  };
  return {
    ...gradient,
    mode,
    layers: gradient.layers.map((layer) => ({
      ...layer,
      stops: layer.stops.map(
        ([at, color, alpha], index) =>
          [at, move(color, hueOfNearestColouredStop(layer.stops, index)), alpha] as const,
      ),
    })),
  };
}

/**
 * Every colour a gradient can show, as the pixels text could land on: each opaque stop, and each
 * translucent stop composited over every opaque one.
 */
export function gradientPixels(gradient: Gradient): string[] {
  const stops = gradient.layers.flatMap((layer) => layer.stops);
  const opaque = stops.filter(([, , alpha]) => alpha >= 1).map(([, color]) => color);
  const under = opaque.length > 0 ? opaque : [stops.at(-1)![1]];
  const all = new Set(under);
  for (const [, color, alpha] of stops)
    if (alpha < 1) for (const pixel of under) all.add(composite(color, alpha, pixel));
  return [...all];
}

/**
 * The deepest depth (0..1) at which `texts` hold `target` on every pixel of `gradient` in `mode`,
 * with no wash over it. Past it Gram washes the gradient as it washes a scene.
 */
export function readableDepth(
  gradient: Gradient,
  mode: Mode,
  texts: readonly string[],
  target: number = AUTO_DEPTH_TEXT_TARGET[mode],
): number {
  const reads = (depth: number) =>
    gradientPixels(gradientAt(gradient, mode, depth)).every((pixel) =>
      texts.every((text) => contrastRatio(text, pixel) >= target),
    );
  if (reads(1)) return 1;
  if (!reads(0)) return 0;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    if (reads(mid)) lo = mid;
    else hi = mid;
  }
  return Math.floor(lo * 100) / 100;
}

const perStop = (
  gradient: Gradient,
  other: Gradient,
  each: (stop: GradientStop, twin: GradientStop) => GradientStop,
): Gradient => ({
  ...gradient,
  layers: gradient.layers.map((layer, l) => ({
    ...layer,
    stops: layer.stops.map((stop, i) => each(stop, other.layers[l]?.stops[i] ?? stop)),
  })),
});

const LIFT_STEPS = 25;

/**
 * `shown` with each stop that page text cannot be read on moved toward the same stop of `calm`
 * (the gradient at depth 0, where text always reads), only as far as that text needs: `main` text
 * to `targets.main`, `quiet` text to `targets.quiet`. Stops text already reads on stay as they
 * are, so a gradient keeps its light and its mid tones and only its far end gives way.
 */
export function liftedForPageText(
  shown: Gradient,
  calm: Gradient,
  text: { readonly main: string; readonly quiet: string },
  targets: { readonly main: number; readonly quiet: number } = { main: 4.5, quiet: 3 },
): Gradient {
  const reads = (color: string) =>
    contrastRatio(text.main, color) >= targets.main &&
    contrastRatio(text.quiet, color) >= targets.quiet;
  return perStop(shown, calm, ([at, color, alpha], [, calmColor]) => {
    for (let step = 0; step <= LIFT_STEPS; step++) {
      const moved = mix(color, calmColor, step / LIFT_STEPS);
      if (reads(moved)) return [at, moved, alpha];
    }
    return [at, calmColor, alpha];
  });
}

/**
 * A surface that follows a gradient: at each stop the surface's own lightness and a little of the
 * stop's hue, at `alpha`. Laid over the gradient it continues it, where one flat colour would sit
 * on it as a slab.
 */
export function surfaceFollowing(shown: Gradient, surface: string, alpha: number): Gradient {
  const { l } = hexToOklch(surface);
  return perStop(shown, shown, ([at, color, stopAlpha]) => {
    const { c, h } = hexToOklch(color);
    return [at, oklchToHex({ l, c: Math.min(c, FOLLOWING_SURFACE_CHROMA), h }), stopAlpha * alpha];
  });
}

const FOLLOWING_SURFACE_CHROMA = 0.035;

const num = (value: number) => Number(value.toFixed(3));
const stopCss = ([at, color, alpha]: GradientStop) => {
  const hex = normalizeHex(color);
  const a = Math.min(1, Math.max(0, alpha));
  if (a >= 1) return `${hex} ${num(at)}%`;
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${num(a)}) ${num(at)}%`;
};

/**
 * The gradient as a CSS `background-image` value. Every part is a number or a normalised hex, so
 * nothing a person typed reaches the stylesheet unchecked.
 */
export function gradientCss(gradient: Gradient): string {
  return gradient.layers
    .map((layer) =>
      layer.kind === "linear"
        ? `linear-gradient(${num(layer.angle)}deg, ${layer.stops.map(stopCss).join(", ")})`
        : `radial-gradient(ellipse ${num(layer.size[0])}% ${num(layer.size[1])}% at ${num(layer.at[0])}% ${num(layer.at[1])}%, ${layer.stops.map(stopCss).join(", ")})`,
    )
    .join(", ");
}

const moreColourful = (from: { l: number; c: number; h: number }) =>
  oklchToHex({ l: from.l, c: Math.min(0.08, Math.max(from.c * 2, 0.025)), h: from.h });

const CARD_LIGHTNESS_IN_LIGHT = 0.972;
const CARD_STEP_ABOVE_PAGE_IN_DARK = 0.055;
const CARD_LIGHTEST_IN_DARK = 0.34;
const CARD_CHROMA = { least: 0.012, most: 0.03 } as const;
const SURFACE_CHROMA = 0.018;
const QUIET_TEXT_CHROMA = 0.05;
const MAIN_TEXT_CHROMA = 0.012;

/**
 * The palette leaned toward a gradient: its page and surface colours mixed with the gradient's
 * own, its cards and its quieter text given the hue of the gradient's most colourful stop, and its
 * accent taken from that stop. Lightness stays the mode's: a light card in light, a dark one in
 * dark, and main text near black or near white. The derivation still holds every token to the
 * contrast targets, so only the seeds and the card move.
 */
export function withGradient(palette: Palette, shown: Gradient): Palette {
  const pixels = gradientPixels(shown);
  const average = hexToOklch(pixels.reduce((sum, pixel, i) => mix(sum, pixel, 1 / (i + 1))));
  const vivid = pixels.toSorted((a, b) => hexToOklch(b).c - hexToOklch(a).c)[0]!;
  const top = hexToOklch(shown.layers.at(-1)!.stops[0]![1]);
  const { c, h } = hexToOklch(vivid);
  const dark = palette.mode === "dark";
  const lead = shown.accent === undefined ? { c, h } : hexToOklch(shown.accent);
  const accent = oklchToHex({
    l: dark ? 0.78 : 0.48,
    c: Math.min(0.13, Math.max(0.06, lead.c * 1.3)),
    h: lead.h,
  });
  const bg = mix(palette.seeds.bg, moreColourful(average), 0.45);
  const hued = (hex: string, chroma: number) => oklchToHex({ l: hexToOklch(hex).l, c: chroma, h });
  return {
    ...palette,
    card: oklchToHex({
      l: dark
        ? Math.min(CARD_LIGHTEST_IN_DARK, hexToOklch(bg).l + CARD_STEP_ABOVE_PAGE_IN_DARK)
        : CARD_LIGHTNESS_IN_LIGHT,
      c: Math.min(CARD_CHROMA.most, Math.max(CARD_CHROMA.least, c * 0.6)),
      h,
    }),
    seeds: {
      ...palette.seeds,
      bg,
      surface: hued(mix(palette.seeds.surface, moreColourful(top), 0.4), SURFACE_CHROMA),
      text: hued(palette.seeds.text, MAIN_TEXT_CHROMA),
      muted: hued(palette.seeds.muted, QUIET_TEXT_CHROMA),
      accent,
      accent2: accent,
    },
  };
}

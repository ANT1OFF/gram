import { composite, contrastRatio, ensureContrast } from "./color.ts";
import { gradientPixels, type Gradient, type GradientStop } from "./gradients.ts";
import { derivePalette, type Mode, type Palette } from "./palette.ts";

const BAND_FROM_INNER_TO_OUTER_EDGE: Readonly<Record<Mode, readonly GradientStop[]>> = {
  light: [
    [0, "#d08463", 0],
    [9, "#cd7b5b", 0.25],
    [16, "#c86f50", 0.75],
    [23, "#c1694a", 1],
    [37, "#e2935f", 1],
    [44, "#8f7f5a", 1],
    [54, "#69694b", 1],
    [66, "#283f5c", 1],
    [77, "#2c4260", 1],
    [84, "#465a76", 0.75],
    [91, "#5c6c84", 0.3],
    [100, "#5c6c84", 0],
  ],
  dark: [
    [0, "#8e4229", 0],
    [9, "#9a4a2f", 0.25],
    [16, "#aa5638", 0.75],
    [24, "#c1694a", 1],
    [37, "#e79a66", 1],
    [44, "#8a7350", 1],
    [54, "#5c5f45", 1],
    [66, "#2a4a6e", 1],
    [78, "#23405f", 0.85],
    [89, "#1d3350", 0.35],
    [100, "#1d3350", 0],
  ],
};
const LIGHT_LINE_AT = 36.4;
const SECOND_LINE_AT = 70;
const LIGHT_LINE: Readonly<Record<Mode, string>> = { light: "#ffe9cc", dark: "#ffd9a8" };

const SHAPES = {
  wide: { width: 1440, height: 900, x: 488, y: -145, inner: 855, band: 448 },
  tall: { width: 390, height: 844, x: -117, y: -51, inner: 522, band: 299 },
} as const;
export type ArcShape = keyof typeof SHAPES;

const fixed = (value: number, digits = 1) => Number(value.toFixed(digits));

const seeded = (seed: number) => {
  let state = seed;
  return () => (state = (state * 16_807) % 2_147_483_647) / 2_147_483_647;
};

const THIN_LINES = 44;

function thinBrokenLinesAlongTheBand(inner: number, band: number) {
  const next = seeded(7);
  return Array.from({ length: THIN_LINES }, () => {
    const r = inner + (0.14 + next() * 0.7) * band;
    const line = [0.08 + next() * 0.5, 0.1 + next() * 0.6].map((part) => fixed(part * r, 0));
    return `<circle r="${fixed(r)}" stroke-width="${fixed(0.25 + next() * 0.5, 2)}" stroke-opacity="${fixed(0.1 + next() * 0.35, 2)}" stroke-dasharray="${line.join(" ")}" stroke-dashoffset="${fixed(next() * 3000, 0)}"/>`;
  }).join("");
}

/**
 * The arc as SVG, drawn from code so nothing is fetched: a band on a circle, its edges and colours
 * torn into grain, with one line of light and thin trails along it. `prefix` keeps its ids apart
 * from another drawing's on the same page.
 */
export function arcSvg(mode: Mode, shape: ArcShape, prefix: string): string {
  const { width, height, x, y, inner, band } = SHAPES[shape];
  const outer = inner + band;
  const id = (name: string) => `${prefix}-${shape}-${name}`;
  const place = (at: number) => (inner + (at / 100) * band) / outer;
  const stop = (at: number, color: string, alpha: number) =>
    `<stop offset="${fixed(place(at), 4)}" stop-color="${color}" stop-opacity="${alpha}"/>`;
  const circle = `gradientUnits="userSpaceOnUse" cx="${x}" cy="${y}" r="${outer}"`;
  const line = place(LIGHT_LINE_AT) * outer;
  const second = place(SECOND_LINE_AT) * outer;
  const light = LIGHT_LINE[mode];
  const brightest = 0.82;
  const past = 40;
  const box = `x="${-past}" y="${-past}" width="${width + 2 * past}" height="${height + 2 * past}"`;
  const glow = (
    [
      [28, 0],
      [33, 0.28],
      [35.6, 0.7],
      [LIGHT_LINE_AT, 1],
      [37.2, 0.7],
      [39.5, 0.28],
      [45, 0],
    ] as const
  ).map(([at, alpha]) => stop(at, light, alpha));
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMidYMid slice" data-arc="${shape}">` +
    `<defs>` +
    `<radialGradient id="${id("band")}" ${circle}>${BAND_FROM_INNER_TO_OUTER_EDGE[mode].map((each) => stop(...each)).join("")}</radialGradient>` +
    `<radialGradient id="${id("glow")}" ${circle}>${glow.join("")}</radialGradient>` +
    `<radialGradient id="${id("near")}" gradientUnits="userSpaceOnUse" cx="${fixed(x + line * Math.cos(brightest))}" cy="${fixed(y + line * Math.sin(brightest))}" r="${fixed(line * 0.62)}">` +
    `<stop offset="0" stop-color="#fff"/><stop offset=".45" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>` +
    `<mask id="${id("sweep")}"><rect ${box} fill="url(#${id("near")})"/></mask>` +
    `<filter id="${id("grain")}" ${box} filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">` +
    `<feTurbulence type="fractalNoise" baseFrequency=".62" numOctaves="2" seed="3" result="noise"/>` +
    `<feDisplacementMap in="SourceGraphic" in2="noise" scale="${fixed(band * 0.17, 0)}" xChannelSelector="R" yChannelSelector="G" result="torn"/>` +
    `<feColorMatrix in="noise" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1.7 0 -.93" result="dark"/>` +
    `<feColorMatrix in="noise" values="0 0 0 0 1 0 0 0 0 .86 0 0 0 0 .68 1.9 0 0 0 -1.02" result="light"/>` +
    `<feComposite in="dark" in2="torn" operator="in" result="darkIn"/><feComposite in="light" in2="torn" operator="in" result="lightIn"/>` +
    `<feMerge><feMergeNode in="torn"/><feMergeNode in="darkIn"/><feMergeNode in="lightIn"/></feMerge></filter>` +
    `</defs>` +
    `<g filter="url(#${id("grain")})"><rect ${box} fill="url(#${id("band")})"/></g>` +
    `<rect ${box} fill="url(#${id("glow")})" mask="url(#${id("sweep")})"/>` +
    `<g transform="translate(${x} ${y})" fill="none" stroke="${light}">${thinBrokenLinesAlongTheBand(inner, band)}` +
    `<circle r="${fixed(second)}" stroke-opacity=".8" stroke-dasharray="${fixed(second * 0.34, 0)} 9999" stroke-dashoffset="${fixed(second * -0.52, 0)}"/></g>` +
    `</svg>`
  );
}

/** The band as one more gradient layer, for a small preview: no grain, no lines. */
export const arcPreview = (mode: Mode): Gradient["layers"][number] => ({
  kind: "radial",
  size: [92, 124],
  at: [30, -18],
  stops: BAND_FROM_INNER_TO_OUTER_EDGE[mode].map(([at, color, alpha]) => [
    62 + at * 0.38,
    color,
    alpha,
  ]),
});

/** Every colour the arc at `strength` (0..1) can show over `ground`. */
export function arcPixels(ground: Gradient, strength: number): string[] {
  const under = gradientPixels(ground);
  return [
    ...BAND_FROM_INNER_TO_OUTER_EDGE[ground.mode],
    [0, LIGHT_LINE[ground.mode], 1] as const,
  ].flatMap(([, color, alpha]) => under.map((pixel) => composite(color, alpha * strength, pixel)));
}

const MOST_UNDER_PAGE_TEXT = 0.26;
const PAGE_TEXT_TARGET = 4.5;
const GRAIN_MARGIN = 0.3;

const readsOn = (pixels: readonly string[], texts: readonly string[]) =>
  pixels.every((pixel) =>
    texts.every((text) => contrastRatio(text, pixel) >= PAGE_TEXT_TARGET + GRAIN_MARGIN),
  );

/** The most of the arc (0..1) that page text in `texts` reads on, up to about a quarter of it. */
export function quietArc(ground: Gradient, texts: readonly string[]): number {
  for (let percent = MOST_UNDER_PAGE_TEXT * 100; percent > 0; percent -= 1)
    if (readsOn(arcPixels(ground, percent / 100), texts)) return percent / 100;
  return 0;
}

/** `palette` with its page text moved only as far as it has to be to read on the quiet arc. */
export function withTextOnArc(palette: Palette, ground: Gradient): Palette {
  const pixels = arcPixels(ground, MOST_UNDER_PAGE_TEXT);
  const way = palette.mode === "light" ? "darker" : "lighter";
  const { colors } = derivePalette(palette);
  const read = (text: string) => ensureContrast(text, pixels, PAGE_TEXT_TARGET + GRAIN_MARGIN, way);
  return {
    ...palette,
    seeds: { ...palette.seeds, text: read(colors.fg), muted: read(colors["fg-muted"]) },
  };
}

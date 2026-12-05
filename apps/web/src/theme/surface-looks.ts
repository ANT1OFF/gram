import { hexToOklch, oklchToHex, type Mode } from "@gram/themes";

import type { SurfacePart, SurfaceStyle } from "./theme";

/** What a look is drawn from: the palette's surfaces and the colours behind each part. */
export interface LookGround {
  mode: Mode;
  /** The palette's surfaces as drawn. */
  surface1: string;
  surface2: string;
  surface3: string;
  /** The gradient's top and middle, or the page's own colour with no gradient on. */
  top: string;
  middle: string;
}

export type LookStyles = Record<SurfacePart, SurfaceStyle>;

/** A built-in look: a starting colour, opacity and blur for each part, worked out per mode. */
export interface SurfaceLook {
  id: string;
  name: string;
  /** What it is like, for its button's description. */
  hint: string;
  make: (ground: LookGround) => LookStyles;
}

const clamp = (value: number, least: number, most: number) =>
  Math.min(most, Math.max(least, value));

/**
 * `surface`'s lightness (moved by `shift`) with the hue of `from`, at most `most` chroma: a
 * surface that belongs to the gradient without changing how text reads on it.
 */
export function tint(from: string, surface: string, most: number, shift = 0) {
  const hue = hexToOklch(from);
  const base = hexToOklch(surface);
  return oklchToHex({
    l: clamp(base.l + shift, 0, 1),
    c: Math.min(hue.c * 0.6, most),
    h: hue.h,
  });
}

/** A colour at an exact lightness and chroma, in the hue of `from`. */
const at = (from: string, l: number, c: number) =>
  oklchToHex({ l, c: Math.min(c, Math.max(hexToOklch(from).c, 0.02)), h: hexToOklch(from).h });

const neutral = (surface: string, shift = 0) => {
  const base = hexToOklch(surface);
  return oklchToHex({ l: clamp(base.l + shift, 0, 1), c: Math.min(base.c, 0.004), h: base.h });
};

/** Glass's own film: near white in light; in dark, a pale film that lightens what is behind it. */
const film = (from: string, mode: Mode) => at(from, mode === "light" ? 0.985 : 0.82, 0.025);

const by = <T>(mode: Mode, light: T, dark: T) => (mode === "light" ? light : dark);

/**
 * The built-in looks. Each is drawn from the gradient behind it in the mode shown, so one look
 * works in light and dark and over every gradient; the person's own values go on top.
 */
export const SURFACE_LOOKS: readonly SurfaceLook[] = [
  {
    id: "tuned",
    name: "Tuned",
    hint: "Sidebar and top bar in the gradient's top hue, softly frosted.",
    make: ({ mode, surface1, surface3, top, middle }) => ({
      sidebar: { color: tint(top, surface1, 0.06), opacity: by(mode, 70, 76), blur: 24 },
      topbar: { color: tint(top, surface1, 0.06), opacity: by(mode, 58, 64), blur: 20 },
      card: { color: tint(middle, surface3, 0.035), opacity: by(mode, 86, 90), blur: 16 },
    }),
  },
  {
    id: "settled",
    name: "Settled",
    hint: "Nearly solid, faintly tinted by the gradient. Calm and easy to read.",
    make: ({ mode, surface1, surface3, top, middle }) => ({
      sidebar: {
        color: tint(top, surface1, 0.04, by(mode, 0, 0.035)),
        opacity: by(mode, 92, 96),
        blur: 12,
      },
      topbar: {
        color: tint(top, surface1, 0.04, by(mode, 0, 0.035)),
        opacity: by(mode, 92, 96),
        blur: 12,
      },
      card: { color: tint(middle, surface3, 0.02), opacity: 98, blur: 0 },
    }),
  },
  {
    id: "soft-glass",
    name: "Soft glass",
    hint: "Frosted panels with the gradient's colour coming through.",
    make: ({ mode, surface3, top, middle }) => ({
      sidebar: { color: film(top, mode), opacity: by(mode, 60, 16), blur: 32 },
      topbar: { color: film(top, mode), opacity: by(mode, 54, 14), blur: 32 },
      card: { color: tint(middle, surface3, 0.025), opacity: by(mode, 82, 86), blur: 20 },
    }),
  },
  {
    id: "clear-rail",
    name: "Clear rail",
    hint: "A see-through sidebar over solid content, like a desktop app's source list.",
    make: ({ mode, surface1, surface2, surface3, top }) => ({
      sidebar: { color: tint(top, surface1, 0.04), opacity: by(mode, 42, 30), blur: 40 },
      topbar: { color: neutral(surface2), opacity: by(mode, 92, 94), blur: 28 },
      card: { color: neutral(surface3), opacity: 96, blur: 0 },
    }),
  },
  {
    id: "glass",
    name: "Glass",
    hint: "As much gradient as text allows, under a heavy blur.",
    make: ({ mode, surface3, top, middle }) => ({
      sidebar: { color: film(top, mode), opacity: by(mode, 32, 8), blur: 40 },
      topbar: { color: film(top, mode), opacity: by(mode, 26, 6), blur: 40 },
      card: { color: tint(middle, surface3, 0.04), opacity: by(mode, 66, 74), blur: 28 },
    }),
  },
  {
    id: "quiet",
    name: "Quiet",
    hint: "A solid rail a step darker than the page, a clear top bar, plain cards.",
    make: ({ mode, surface1, surface3, top }) => ({
      sidebar: {
        color: tint(top, surface1, 0.012, by(mode, -0.025, -0.03)),
        opacity: 100,
        blur: 0,
      },
      topbar: { color: tint(top, surface1, 0.012), opacity: 0, blur: 0 },
      card: { color: neutral(surface3), opacity: 100, blur: 0 },
    }),
  },
  {
    id: "tinted",
    name: "Tinted",
    hint: "The sidebar and top bar take the gradient's colour boldly; cards stay plain.",
    make: ({ mode, surface3, top }) => ({
      sidebar: { color: at(top, by(mode, 0.88, 0.3), by(mode, 0.07, 0.07)), opacity: 94, blur: 16 },
      topbar: { color: at(top, by(mode, 0.88, 0.3), by(mode, 0.07, 0.07)), opacity: 94, blur: 16 },
      card: { color: neutral(surface3), opacity: 98, blur: 0 },
    }),
  },
  {
    id: "paper",
    name: "Paper",
    hint: "Warm, solid and flat, as if printed. The gradient only shows around the edges.",
    make: ({ mode, surface1, surface2, surface3 }) => {
      const warm = (surface: string, shift: number) =>
        oklchToHex({
          l: clamp(hexToOklch(surface).l + shift, 0, 1),
          c: by(mode, 0.012, 0.008),
          h: 75,
        });
      return {
        sidebar: { color: warm(surface1, by(mode, -0.01, 0)), opacity: 100, blur: 0 },
        topbar: { color: warm(surface2, 0), opacity: 100, blur: 0 },
        card: { color: warm(surface3, 0), opacity: 100, blur: 0 },
      };
    },
  },
  {
    id: "open",
    name: "Open",
    hint: "No panels at all: the gradient runs under the sidebar and top bar; cards float.",
    make: ({ mode, surface1, surface3, top, middle }) => ({
      sidebar: { color: tint(top, surface1, 0.05), opacity: by(mode, 14, 18), blur: 8 },
      topbar: { color: tint(top, surface1, 0.05), opacity: by(mode, 10, 14), blur: 8 },
      card: { color: tint(middle, surface3, 0.03), opacity: by(mode, 92, 94), blur: 12 },
    }),
  },
  {
    id: "frost",
    name: "Frost",
    hint: "Colourless frosted glass: the gradient's light without its hue.",
    make: ({ mode, surface1, surface3 }) => ({
      sidebar: {
        color: neutral(surface1, by(mode, 0.02, 0.1)),
        opacity: by(mode, 70, 62),
        blur: 40,
      },
      topbar: {
        color: neutral(surface1, by(mode, 0.02, 0.1)),
        opacity: by(mode, 64, 56),
        blur: 40,
      },
      card: { color: neutral(surface3), opacity: by(mode, 86, 90), blur: 24 },
    }),
  },
  {
    id: "dark-rail",
    name: "Dark rail",
    hint: "A deep sidebar and top bar in the gradient's hue, in light mode as well as dark.",
    make: ({ mode, surface3, top }) => ({
      sidebar: { color: at(top, by(mode, 0.3, 0.2), 0.06), opacity: 96, blur: 16 },
      topbar: { color: at(top, by(mode, 0.3, 0.2), 0.06), opacity: 96, blur: 16 },
      card: { color: neutral(surface3), opacity: 98, blur: 0 },
    }),
  },
];

export const lookById = (id: string | undefined) =>
  id === undefined ? undefined : SURFACE_LOOKS.find((look) => look.id === id);

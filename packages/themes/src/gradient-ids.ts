/**
 * The gradients' ids, apart from what draws them (`GRADIENTS`), so code that only has to know a
 * gradient by name, such as reading a stored preference before first paint, loads none of it.
 */
export const GRADIENT_IDS = [
  "snow-country",
  "lantern-dusk",
  "harbor-dawn",
  "tottori",
  "deep-blue",
  "ink-blue",
  "midnight-harbor",
] as const;

export type GradientId = (typeof GRADIENT_IDS)[number];

export const isGradientId = (value: unknown): value is GradientId =>
  typeof value === "string" && (GRADIENT_IDS as readonly string[]).includes(value);

/**
 * What is laid over a gradient: nothing (`smooth`, the default), or a fine pattern drawn in code.
 * `grain` also keeps a long shallow gradient from banding.
 */
export const GRADIENT_TEXTURES = ["smooth", "grain", "stipple", "lines", "linen"] as const;

export type GradientTexture = (typeof GRADIENT_TEXTURES)[number];

export const DEFAULT_GRADIENT_TEXTURE: GradientTexture = "smooth";

/** The colours of a gradient a person makes: top to bottom, and a glow low on the right. */
export interface CustomGradient {
  readonly top: string;
  readonly middle: string;
  readonly bottom: string;
  readonly glow: string;
}

export const CUSTOM_GRADIENT_KEYS = ["top", "middle", "bottom", "glow"] as const;

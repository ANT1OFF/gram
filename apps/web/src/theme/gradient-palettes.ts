import type { GradientId } from "@gram/themes";

/**
 * A gradient palette: a gradient and the surface look made for it, picked as one. Each has a light
 * and a dark version, as the gradient and the look are both drawn for the mode shown.
 */
export interface GradientPalette {
  id: string;
  name: string;
  gradient: GradientId;
  look: string;
}

export const GRADIENT_PALETTES: readonly GradientPalette[] = [
  { id: "kyoto-night", name: "Kyoto night", gradient: "kyoto-dusk", look: "dark-rail" },
  { id: "fuji-calm", name: "Fuji calm", gradient: "fuji-morning", look: "settled" },
  { id: "harbor-mist", name: "Harbor mist", gradient: "harbor-dawn", look: "soft-glass" },
  { id: "persimmon", name: "Persimmon", gradient: "persimmon-haze", look: "tinted" },
  { id: "deep-water", name: "Deep water", gradient: "deep-blue", look: "clear-rail" },
  { id: "midnight", name: "Midnight", gradient: "midnight-harbor", look: "quiet" },
  { id: "indigo-hour", name: "Indigo hour", gradient: "indigo-dusk", look: "tuned" },
  { id: "lantern", name: "Lantern", gradient: "lantern-dusk", look: "soft-glass" },
  { id: "ember", name: "Ember arc", gradient: "ember-arc", look: "soft-glass" },
];

import * as Schema from "effect/Schema";

/**
 * A background behind the app: a picture (`SCENES` in `@gram/themes`), a gradient (`GRADIENTS`),
 * the person's own gradient (`custom`), or none.
 */
export const BackdropId = Schema.Literals([
  "off",
  "fjord",
  "dunes",
  "pines",
  "coast",
  "peaks",
  "waves",
  "snow-country",
  "lantern-dusk",
  "harbor-dawn",
  "tottori",
  "deep-blue",
  "ink-blue",
  "midnight-harbor",
  "linen",
  "sandstone",
  "cream-gold",
  "steel-night",
  "indigo-dusk",
  "fuji-morning",
  "persimmon-haze",
  "kyoto-dusk",
  "ember-arc",
  "custom",
]);
export type BackdropId = typeof BackdropId.Type;

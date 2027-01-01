import { describe, expect, it } from "vitest";

import { arcPixels, arcSvg, quietArc, withTextOnArc } from "./arc.ts";
import { contrastRatio } from "./color.ts";
import { GRADIENTS, gradientAt, gradientPixels, withGradient, type Gradient } from "./gradients.ts";
import { derivePalette } from "./palette.ts";
import { PRESET_PALETTES } from "./presets.ts";
import { leastSurfaceAlpha } from "./scenes.ts";

const drawnWithArc = (GRADIENTS as readonly Gradient[]).filter((gradient) => gradient.arc);

describe("the arc", () => {
  it.each(PRESET_PALETTES.map((palette) => [palette.id, palette] as const))(
    "keeps page text readable on the quiet arc in %s, with some of the arc left to see",
    (_, palette) => {
      for (const gradient of drawnWithArc) {
        const ground = gradientAt(gradient, palette.mode, 1);
        const { colors } = derivePalette(withTextOnArc(withGradient(palette, ground), ground));
        const texts = [colors.fg, colors["fg-muted"]];
        const quiet = quietArc(ground, texts);
        expect(quiet).toBeGreaterThan(0.2);
        for (const pixel of arcPixels(ground, quiet))
          for (const text of texts) expect(contrastRatio(text, pixel)).toBeGreaterThanOrEqual(4.5);
      }
    },
  );

  it("shows none of itself under text that would not read on it", () => {
    const [gradient] = drawnWithArc;
    expect(quietArc(gradient!, ["#b8ab98"])).toBe(0);
  });

  it("leaves a card see-through where its text still reads over the full arc", () => {
    for (const palette of PRESET_PALETTES) {
      const ground = gradientAt(drawnWithArc[0]!, palette.mode, 1);
      const { colors } = derivePalette(withTextOnArc(withGradient(palette, ground), ground));
      expect(leastSurfaceAlpha(colors, arcPixels(ground, 1), 0.3)).toBeLessThan(1);
    }
  });

  it("has a ground of its own in each mode", () => {
    for (const gradient of drawnWithArc) {
      const [light, dark] = (["light", "dark"] as const).map((mode) =>
        gradientPixels(gradientAt(gradient, mode, 1)),
      );
      expect(Math.min(...light!.map((pixel) => contrastRatio(pixel, "#000000")))).toBeGreaterThan(
        12,
      );
      expect(Math.min(...dark!.map((pixel) => contrastRatio(pixel, "#ffffff")))).toBeGreaterThan(
        12,
      );
    }
  });

  it("is drawn the same each time, fetches nothing and keeps its ids to itself", () => {
    const drawings = (["light", "dark"] as const).flatMap((mode) =>
      (["wide", "tall"] as const).map((shape) => arcSvg(mode, shape, "one")),
    );
    expect(arcSvg("light", "wide", "one")).toBe(drawings[0]);
    for (const drawing of drawings) {
      expect(drawing).not.toMatch(/NaN|undefined|href|<script|<image/);
      const ids = [...drawing.matchAll(/ id="([^"]+)"/g)].map(([, id]) => id!);
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ids) expect(id).toMatch(/^one-(wide|tall)-/);
      for (const [, used] of drawing.matchAll(/url\(#([^)]+)\)/g)) expect(ids).toContain(used);
    }
  });
});

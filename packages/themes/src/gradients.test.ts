import { describe, expect, it } from "vitest";

import { composite, contrastRatio } from "./color.ts";
import {
  customGradient,
  GRADIENTS,
  gradientAt,
  gradientCss,
  gradientPixels,
  readableDepth,
  withGradient,
  type Gradient,
} from "./gradients.ts";
import { derivePalette } from "./palette.ts";
import { PRESET_PALETTES } from "./presets.ts";
import { pixelLevels, SURFACES_IDS } from "./scenes.ts";

const vivid = customGradient({
  top: "#ff0055",
  middle: "#00ff99",
  bottom: "#2200ff",
  glow: "#ffee00",
});

describe("gradients", () => {
  // As the app draws it: the gradient at the depth Auto picks and at full depth, the palette leaned
  // toward it or not, and the wash and surfaces the levels give it.
  it.each(PRESET_PALETTES.map((palette) => [palette.id, palette] as const))(
    "keeps text at the contrast target over every gradient in %s",
    (_, palette) => {
      const failures: string[] = [];
      const base = derivePalette(palette).colors;
      for (const gradient of [...GRADIENTS, vivid] as Gradient[]) {
        const auto = readableDepth(gradient, palette.mode, [base.fg, base["fg-muted"]]);
        for (const depth of [auto, 1]) {
          const shown = gradientAt(gradient, palette.mode, depth);
          for (const leaned of [palette, withGradient(palette, shown)]) {
            const { colors } = derivePalette(leaned);
            const pixels = gradientPixels(shown);
            for (const surfaces of SURFACES_IDS) {
              const { scrim, alpha } = pixelLevels(colors, pixels, 0, surfaces);
              for (const pixel of pixels) {
                const page = composite(colors["surface-2"], scrim, pixel);
                const card = composite(colors["surface-3"], alpha, page);
                for (const key of ["fg", "fg-muted"] as const)
                  if (contrastRatio(colors[key], page) < 4.5)
                    failures.push(`${gradient.id} ${depth} page ${key}`);
                for (const key of ["fg", "fg-muted", "fg-subtle", "accent-text"] as const)
                  if (contrastRatio(colors[key], card) < 4.5)
                    failures.push(`${gradient.id} ${depth} ${surfaces} card ${key}`);
              }
            }
          }
        }
      }
      expect([...new Set(failures)]).toEqual([]);
    },
  );

  it("draws each gradient exactly as made at full depth in its own mode", () => {
    for (const gradient of GRADIENTS) expect(gradientAt(gradient, gradient.mode, 1)).toBe(gradient);
  });

  it("builds its CSS from numbers and checked hex only", () => {
    expect(() =>
      gradientCss({
        ...vivid,
        layers: [{ kind: "linear", angle: 0, stops: [[0, "red);background:url(x", 1]] }],
      }),
    ).toThrow();
    expect(() =>
      customGradient({ top: "#fff", middle: "#000", bottom: "url(x)", glow: "#123456" }),
    ).toThrow();
    expect(gradientCss(vivid)).not.toMatch(/url|;|\{/);
  });
});

import { describe, expect, it } from "vitest";

import { composite, contrastRatio, hexToOklch } from "./color.ts";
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
import { pageTextReadsOn, surfaceAlphaOver, SURFACES_IDS } from "./scenes.ts";

const vivid = customGradient({
  top: "#ff0055",
  middle: "#00ff99",
  bottom: "#2200ff",
  glow: "#ffee00",
});

describe("gradients", () => {
  // As the app draws it, with no wash over the gradient: at the depth Auto picks, text on the page
  // itself reads; at that depth and at full depth, with the palette leaned toward the gradient or
  // not, text on cards and on the sidebar reads at the opacity the levels give them.
  it.each(PRESET_PALETTES.map((palette) => [palette.id, palette] as const))(
    "keeps text at the contrast target over every gradient in %s",
    (_, palette) => {
      const failures: string[] = [];
      const base = derivePalette(palette).colors;
      for (const gradient of [...GRADIENTS, vivid] as Gradient[]) {
        const auto = readableDepth(gradient, palette.mode, [base.fg, base["fg-muted"]]);
        for (const depth of [auto, 1]) {
          const shown = gradientAt(gradient, palette.mode, depth);
          const pixels = gradientPixels(shown);
          if (depth === auto && auto > 0 && !pageTextReadsOn(base, pixels, 4.5))
            failures.push(`${gradient.id} page text at Auto`);
          for (const leaned of [palette, withGradient(palette, shown)]) {
            const { colors } = derivePalette(leaned);
            for (const surfaces of SURFACES_IDS) {
              const alpha = surfaceAlphaOver(colors, pixels, surfaces);
              for (const pixel of pixels)
                for (const surface of ["surface-3", "surface-1"] as const) {
                  const under = composite(colors[surface], alpha, pixel);
                  for (const key of ["fg", "fg-muted", "fg-subtle", "accent-text"] as const)
                    if (contrastRatio(colors[key], under) < 4.5)
                      failures.push(`${gradient.id} ${depth} ${surfaces} ${surface} ${key}`);
                }
            }
          }
        }
      }
      expect([...new Set(failures)]).toEqual([]);
    },
  );

  it("tints a card toward the gradient and keeps it a light card in light, a dark one in dark", () => {
    for (const palette of PRESET_PALETTES.filter((p) => p.id.startsWith("neutral")))
      for (const gradient of GRADIENTS) {
        const leaned = withGradient(palette, gradientAt(gradient, palette.mode, 1));
        const card = hexToOklch(derivePalette(leaned).colors["surface-3"]);
        expect(card.c).toBeGreaterThan(0.01);
        if (palette.mode === "light") expect(card.l).toBeGreaterThan(0.94);
        else expect(card.l).toBeLessThan(0.4);
      }
  });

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

// @vitest-environment happy-dom
import { composite, contrastRatio, arcPixels, derivePalette, PRESET_PALETTES } from "@gram/themes";
import { afterEach, describe, expect, it } from "vitest";

import {
  gradientFor,
  gradientStyle,
  showGradient,
  syncGradient,
  type GradientLook,
} from "./backdrop-gradient";
import { effectiveSurfaces } from "./surface-style";
import { SURFACE_LOOKS } from "./surface-looks";
import { formatSurfaceStyles } from "./surface-prefs";

const look: GradientLook = { depth: "auto", match: true, texture: "smooth", cards: 96 };
const arc = gradientFor("ember-arc", undefined)!;
const plain = gradientFor("harbor-dawn", undefined)!;
const [light, dark] = (["light", "dark"] as const).map((mode) =>
  PRESET_PALETTES.find((palette) => palette.mode === mode)!,
);
const draw = (palette = light, gradient: typeof arc | undefined = arc, scene = "ember-arc") =>
  syncGradient(document, palette, scene, gradient, look, "frosted", false);
const layer = () => document.getElementById("gram-backdrop");
const css = () => document.getElementById("gram-backdrop-style")?.textContent ?? "";

afterEach(() => syncGradient(document, undefined, "off", undefined, look, "solid", false));

describe("a gradient with an arc", () => {
  it("shows all of the arc only on a page that keeps its text on cards", () => {
    const { arc: strength } = showGradient(light!, arc, look, false);
    expect(strength!.open).toBe(1);
    expect(strength!.quiet).toBeLessThan(0.3);
    draw();
    expect(css()).toContain(`#gram-backdrop { --arc: ${strength!.quiet}; }`);
    expect(css()).toContain(":has([data-backdrop-open]) #gram-backdrop { --arc: 1; }");
  });

  it.each([
    [50, 0.5],
    [0, 0],
  ])("is softer everywhere at depth %i", (depth, share) => {
    const full = showGradient(light!, arc, look, false).arc!;
    const { arc: strength } = showGradient(light!, arc, { ...look, depth }, false);
    expect(strength!.open).toBe(share);
    expect(strength!.quiet).toBeLessThanOrEqual(full.quiet * share + 0.01);
  });

  it.each(PRESET_PALETTES.map((palette) => [palette.id, palette] as const))(
    "keeps links, errors and states readable on the page in %s, matched or not",
    (_, palette) => {
      for (const match of [true, false]) {
        const shown = showGradient(palette, arc, { ...look, match }, false);
        const styles = gradientStyle("ember-arc", shown, "frosted");
        const [, block] = styles.match(/:not\(\[data-contrast="more"\]\) \{([^}]*)\}/)!;
        const colours = [...block!.matchAll(/--([a-z-]+): (#[0-9a-f]{6});/g)];
        expect(colours.map(([, name]) => name)).toEqual(
          expect.arrayContaining(["danger-text", "accent-text", "fg-subtle", "warning-text"]),
        );
        for (const pixel of arcPixels(shown.gradient, shown.arc!.quiet))
          for (const [, , colour] of colours)
            expect(contrastRatio(colour!, pixel)).toBeGreaterThanOrEqual(4.5);
      }
    },
  );

  it.each(["", "look:soft-glass"])("raises a person's own see-through bars over it (%s)", (id) => {
    const shown = showGradient(light!, arc, look, false);
    const own = formatSurfaceStyles(
      { sidebar: { opacity: 20 }, card: { opacity: 20, color: "#113355" } },
      id || undefined,
    );
    const { sidebar, topbar, card } = effectiveSurfaces(own, light, shown);
    expect(sidebar!.opacity).toBeGreaterThanOrEqual(shown.cardsFloor);
    expect(topbar!.opacity).toBe(sidebar!.opacity);
    expect(card!.color).toBe("#113355");
    expect(card!.opacity).toBeGreaterThan(20);
    const plainly = showGradient(light!, plain, look, false);
    expect(effectiveSurfaces(own, light, plainly).sidebar!.opacity).toBe(20);
  });

  it("is drawn once per mode, and goes with the gradient", () => {
    draw();
    const [wide, tall] = layer()!.children;
    expect([wide, tall].map((one) => one!.getAttribute("data-arc"))).toEqual(["wide", "tall"]);
    draw();
    expect(layer()!.children[0]).toBe(wide);
    draw(dark);
    expect(layer()!.children[0]).not.toBe(wide);
    draw(light, plain, "harbor-dawn");
    expect(layer()!.children).toHaveLength(0);
    expect(css()).not.toContain("--arc");
  });

  it.each(PRESET_PALETTES.map((palette) => [palette.id, palette] as const))(
    "keeps the sidebar and the top bar readable over it in every look in %s",
    (_, palette) => {
      const shown = showGradient(palette, arc, look, false);
      const { colors } = derivePalette(shown.palette);
      for (const { id } of SURFACE_LOOKS) {
        const { sidebar } = effectiveSurfaces(`look:${id}`, palette, shown);
        if (sidebar!.color !== undefined) {
          expect(sidebar!.opacity).toBeGreaterThanOrEqual(shown.cardsFloor);
          continue;
        }
        for (const pixel of arcPixels(shown.gradient, shown.arc!.open)) {
          const seen = composite(colors["surface-1"], sidebar!.opacity! / 100, pixel);
          expect(contrastRatio(colors.fg, seen)).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(colors["fg-muted"], seen)).toBeGreaterThanOrEqual(4.5);
        }
      }
    },
  );
});

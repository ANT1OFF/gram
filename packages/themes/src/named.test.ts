import { describe, expect, it } from "vitest";
import { contrastRatio } from "./color.ts";
import { colorsNamed } from "./named.ts";
import { PRESET_PALETTES } from "./presets.ts";

describe("the colours of a palette a page names", () => {
  it.each(PRESET_PALETTES)("stay readable for $id with or without an accent", ({ id, mode }) => {
    for (const named of [id, `${id}~rose`]) {
      const colors = colorsNamed(named, mode, true);
      for (const on of [colors["surface-3"], colors["surface-2"]])
        for (const text of [colors.fg, colors["warning-text"]])
          expect(contrastRatio(text, on), named).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps the named petrol and neutral dark palettes distinct", () => {
    expect(colorsNamed("petrol-dark", "dark", false)).not.toEqual(
      colorsNamed("neutral-dark", "dark", false),
    );
  });

  it("are the default for the mode when it names nothing known", () => {
    const light = colorsNamed("neutral", "light", true);
    const dark = colorsNamed("neutral-dark", "dark", false);
    for (const odd of ["custom-1", "#fff", "neutral~nope", "neutral~rose~x", 7, null, {}]) {
      expect(colorsNamed(odd, "light", true), String(odd)).toEqual(light);
      expect(colorsNamed(odd, "sepia", true), String(odd)).toEqual(dark);
    }
  });
});

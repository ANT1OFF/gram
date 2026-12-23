import { describe, expect, it } from "vitest";
import { contrastRatio } from "./color.ts";
import { colorsNamed } from "./named.ts";
import { PRESET_PALETTES } from "./presets.ts";

describe("the colours of a palette a page names", () => {
  it("are that palette's, with its accent, and can always be read", () => {
    for (const { id, mode } of PRESET_PALETTES)
      for (const named of [id, `${id}~rose`]) {
        const colors = colorsNamed(named, mode, true);
        for (const on of [colors["surface-3"], colors["surface-2"]])
          for (const text of [colors.fg, colors["warning-text"]])
            expect(contrastRatio(text, on), named).toBeGreaterThanOrEqual(4.5);
      }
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

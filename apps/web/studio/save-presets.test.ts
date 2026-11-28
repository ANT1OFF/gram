import { describe, expect, it } from "vitest";

import { SHIPPED_PRESETS } from "@/companion/presets/presets";

import { checkPresetsBody, PRESETS_BODY_MAX } from "./save-presets";
import { presetsText } from "./studio-model";

const refused = (body: string) => {
  const checked = checkPresetsBody(body);
  if (checked.ok) throw new Error("expected a refusal");
  return checked;
};

describe("checking a save", () => {
  it("accepts the set Gram ships and answers the text to write", () => {
    const checked = checkPresetsBody(presetsText(SHIPPED_PRESETS));
    expect(checked).toEqual({
      ok: true,
      text: presetsText(SHIPPED_PRESETS),
      count: SHIPPED_PRESETS.length,
    });
  });

  it("refuses what isn't JSON, is too large, or isn't a presets file", () => {
    expect(refused("{").status).toBe(400);
    expect(refused(" ".repeat(PRESETS_BODY_MAX + 1)).status).toBe(413);
    expect(refused("{}").status).toBe(422);
  });

  it("refuses an empty set and a set with a skin that doesn't read", () => {
    expect(refused(presetsText([])).message).toContain("at least one");
    const [first] = SHIPPED_PRESETS;
    const broken = JSON.stringify({
      schema: "gram.companion-presets/1",
      presets: [first, { schema: "gram.companion-skin/2", id: "X" }],
    });
    expect(refused(broken).message).toContain("Preset 2");
  });

  it("refuses a skin that can't be seen on the glass", () => {
    const [first] = SHIPPED_PRESETS;
    if (first === undefined) throw new Error("needs a preset");
    const faint = JSON.stringify({
      schema: "gram.companion-presets/1",
      presets: [{ ...first, colours: { ...first.colours, body: "surface-1" } }],
    });
    expect(refused(faint).message).toContain("hard to see");
  });
});

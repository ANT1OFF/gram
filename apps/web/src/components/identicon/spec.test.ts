import { describe, expect, it } from "vitest";

import { drawIdenticon, identiconInitials, parseIdenticonSpec } from "./spec";

describe("identicon spec", () => {
  it("draws the same icons from the same seed, and other icons from another", () => {
    expect(drawIdenticon("agt_1")).toEqual(drawIdenticon("agt_1"));
    const many = new Set(
      Array.from({ length: 40 }, (_, n) => JSON.stringify(drawIdenticon(`agt_${n}`))),
    );
    expect(many.size).toBeGreaterThan(30);
  });

  it("takes back a drawn spec as it is", () => {
    const spec = drawIdenticon("agt_2");
    expect(parseIdenticonSpec(JSON.parse(JSON.stringify(spec)))).toEqual(spec);
  });

  it("refuses unknown part ids, missing parts, extra keys and markup", () => {
    const spec = drawIdenticon("agt_3");
    for (const bad of [
      null,
      "robot",
      [],
      { companion: spec.companion },
      { ...spec, extra: 1 },
      { ...spec, companion: { ...spec.companion, kind: "<svg onload=alert(1)>" } },
      { ...spec, companion: { ...spec.companion, glow: "x" } },
      { ...spec, professional: { ...spec.professional, colour: 4 } },
    ])
      expect(parseIdenticonSpec(bad)).toBeUndefined();
  });

  it("takes two initials from a name", () => {
    expect(identiconInitials("PR reviewer")).toBe("PR");
    expect(identiconInitials("Win/loss notes")).toBe("WL");
    expect(identiconInitials("")).toBe("");
  });
});

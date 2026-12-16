import { describe, expect, it } from "vitest";

import { drawIdenticon, drawPebble, identiconInitials, parseIdenticonSpec } from "./spec";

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

  it("never draws a pebble: one is only ever chosen", () => {
    for (let n = 0; n < 20; n += 1) expect(drawIdenticon(`agt_${n}`)).not.toHaveProperty("pebble");
  });

  it("draws a pebble that wears nothing, the same one for the same seed", () => {
    expect(drawPebble("agt_4")).toEqual(drawPebble("agt_4"));
    for (let n = 0; n < 20; n += 1) expect(drawPebble(`agt_${n}`).wear).toBe("none");
  });

  it("takes back a spec with a pebble as it is", () => {
    const spec = { ...drawIdenticon("agt_5"), pebble: { ...drawPebble("agt_5"), wear: "cap" } };
    expect(parseIdenticonSpec(JSON.parse(JSON.stringify(spec)))).toEqual(spec);
  });

  it("leaves out a pebble it cannot read, and keeps the rest of the spec", () => {
    const spec = drawIdenticon("agt_6");
    const pebble = drawPebble("agt_6");
    for (const bad of [
      null,
      "pebble",
      { ...pebble, wear: "crown" },
      { ...pebble, shape: "<svg onload=alert(1)>" },
      { ...pebble, glow: true },
      { shape: pebble.shape },
    ])
      expect(parseIdenticonSpec({ ...spec, pebble: bad })).toEqual(spec);
  });

  it("takes two initials from a name", () => {
    expect(identiconInitials("PR reviewer")).toBe("PR");
    expect(identiconInitials("Win/loss notes")).toBe("WL");
    expect(identiconInitials("")).toBe("");
  });
});

import { describe, expect, it } from "vitest";

import { drawIdenticon, parseIdenticonSpec } from "./spec";

describe("identicon spec", () => {
  it("never draws something to wear: wear is only ever chosen", () => {
    for (let n = 0; n < 40; n += 1) expect(drawIdenticon(`agt_${n}`).wear).toBe("none");
  });

  it("takes back a spec as it is, wear included", () => {
    const spec = { ...drawIdenticon("agt_2"), wear: "cap" };
    expect(parseIdenticonSpec(JSON.parse(JSON.stringify(spec)))).toEqual(spec);
  });

  it("refuses unknown part ids, missing parts, extra keys and markup", () => {
    const spec = drawIdenticon("agt_3");
    for (const bad of [
      null,
      "pebble",
      [],
      { shape: spec.shape },
      { ...spec, glow: true },
      { ...spec, wear: "crown" },
      { ...spec, shape: "<svg onload=alert(1)>" },
      { ...spec, hue: 4 },
    ])
      expect(parseIdenticonSpec(bad)).toBeUndefined();
  });

  it("reads a spec saved before there was one set: its pebble, or nothing", () => {
    const pebble = { ...drawIdenticon("agt_4"), wear: "grad" };
    const companion = { style: "toy", kind: "robot" };
    const professional = { form: "mark" };
    expect(parseIdenticonSpec({ companion, professional, pebble })).toEqual(pebble);
    expect(parseIdenticonSpec({ companion, professional })).toBeUndefined();
    expect(
      parseIdenticonSpec({ companion, professional, pebble: { ...pebble, wear: "crown" } }),
    ).toBeUndefined();
  });
});

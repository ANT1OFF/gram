import { describe, expect, it } from "vitest";

import { decodeCompanionSkin } from "@gram/contracts";

import { BUILT_IN_SKINS } from "../companion-skin";
import { mulberry32, newSeed, randomizeKit } from "./randomize";

const PIP = BUILT_IN_SKINS.find((skin) => skin.renderer.kind === "kit") ?? BUILT_IN_SKINS[0]!;
const kit = PIP.renderer.kind === "kit" ? PIP.renderer.kit : undefined;

describe("randomize", () => {
  it("draws the same avatar from the same seed", () => {
    if (kit === undefined) throw new Error("no kit");
    expect(randomizeKit("pebble", PIP, kit, new Set())).toEqual(
      randomizeKit("pebble", PIP, kit, new Set()),
    );
  });

  it("draws a valid, readable avatar from 1,000 seeds", () => {
    if (kit === undefined) throw new Error("no kit");
    const random = mulberry32(7);
    let fresh = 0;
    for (let i = 0; i < 1000; i += 1) {
      const skin = randomizeKit(newSeed(random), PIP, kit, new Set());
      expect(decodeCompanionSkin(JSON.parse(JSON.stringify(skin))).ok).toBe(true);
      if (skin !== PIP) fresh += 1;
    }
    expect(fresh).toBe(1000);
  });

  it("keeps locked parts", () => {
    if (kit === undefined) throw new Error("no kit");
    const skin = randomizeKit("abc234", PIP, kit, new Set(["eyes", "colours"]));
    expect(skin.renderer.kind === "kit" && skin.renderer.kit.eyes).toEqual(kit.eyes);
    expect(skin.colours).toEqual(PIP.colours);
  });
});

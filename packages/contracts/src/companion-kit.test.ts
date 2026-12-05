import { describe, expect, it } from "vitest";

import { kitLoopPeriod } from "./companion-kit.ts";
import { kitFromParams, kitProblems } from "./companion-kit-rules.ts";
import { decodeCompanionSkin } from "./companion-skin.ts";

const kitSkin = (kit: unknown, extra: Record<string, unknown> = {}) => ({
  schema: "gram.companion-skin/2",
  id: "kitty",
  name: "Kitty",
  avatar: { shape: "circle", size: 40 },
  renderer: { kind: "kit", kit },
  motion: { intensity: "lively" },
  colours: { body: "fg", ink: "surface-1", accent: "accent", accessory: "fg-muted" },
  glass: { tint: "surface-3", alpha: 0.58, blur: 22, radius: 18 },
  ...extra,
});

const base = {
  body: { kind: "circle" },
  eyes: { kind: "dot" },
  mouth: { kind: "smile" },
  accessories: [{ kind: "antenna" }],
  mark: { kind: "none" },
  motion: { states: {} },
};

const problems = (kit: unknown, extra?: Record<string, unknown>) => {
  const decoded = decodeCompanionSkin(kitSkin(kit, extra));
  return decoded.ok ? [] : decoded.problems;
};

describe("the kit schema", () => {
  it("accepts a plain kit", () => expect(problems(base)).toEqual([]));

  it.each([
    ["an unknown field", { ...base, sparkle: true }],
    ["an out-of-range number", { ...base, body: { kind: "circle", scale: 3 } }],
    ["a pupil on dot eyes", { ...base, eyes: { kind: "dot", pupil: 0.5 } }],
    ["two crown accessories", { ...base, accessories: [{ kind: "antenna" }, { kind: "halo" }] }],
    ["a count on an antenna", { ...base, accessories: [{ kind: "antenna", count: 2 }] }],
    [
      "five tracks in one pose",
      {
        ...base,
        motion: {
          states: {
            hover: Array.from({ length: 5 }, () => ({
              target: "stage",
              preset: "pop",
              intensity: 1,
            })),
          },
        },
      },
    ],
    [
      "a loop outside Working",
      {
        ...base,
        motion: { states: { hover: [{ target: "body", preset: "breathe", intensity: 1 }] } },
      },
    ],
    [
      "a loop under 1.6 s",
      {
        ...base,
        motion: {
          states: { working: [{ target: "body", preset: "breathe", intensity: 1, duration: 0.5 }] },
        },
      },
    ],
    [
      "an orbit with no ring to turn",
      {
        ...base,
        motion: { states: { working: [{ target: "accessory", preset: "orbit", intensity: 1 }] } },
      },
    ],
    [
      "a morph to its own shape",
      {
        ...base,
        motion: {
          states: { reply: [{ target: "body", preset: "morph", intensity: 1, morphTo: "circle" }] },
        },
      },
    ],
    [
      "an accessory far outside the icon",
      { ...base, accessories: [{ kind: "antenna", y: -4, scale: 1.4 }] },
    ],
    ["eyes off the body", { ...base, eyes: { kind: "dot", x: 3, spacing: 18, size: 1.6 } }],
  ])("refuses %s", (_, kit) => expect(problems(kit)).not.toEqual([]));

  it("refuses danger as a body colour and outline keys on a params skin", () => {
    expect(problems(base, { colours: { body: "danger" } })).not.toEqual([]);
    const params = {
      ...kitSkin(base),
      renderer: {
        kind: "params",
        params: { shape: "circle", eyes: "dot", mouth: "smile", accessory: "none", mark: "none" },
      },
      colours: { outline: "fg" },
    };
    expect(decodeCompanionSkin(params).ok).toBe(false);
  });

  it("keeps every loop at 1.6 s or slower within the bounds", () => {
    for (const preset of ["breathe", "sway", "glow", "spin", "orbit"] as const)
      for (const calm of [true, false])
        expect(
          kitLoopPeriod({ target: "accessory", preset, intensity: 1, duration: 0.75 }, calm),
        ).toBeGreaterThanOrEqual(1600);
  });
});

describe("kitFromParams", () => {
  it("draws Beacon as a squircle with an antenna, a ring and the legacy motion", () => {
    const kit = kitFromParams({
      shape: "squircle",
      eyes: "line",
      mouth: "flat",
      accessory: "antenna",
      mark: "none",
    });
    expect(kit.body).toEqual({ kind: "squircle", roundness: 0.625 });
    expect(kit.accessories).toEqual([{ kind: "antenna" }]);
    expect(kit.mark.kind).toBe("ring");
    expect(kit.motion.states.working?.[0]?.preset).toBe("glow");
    expect(kitProblems(kit, "lively")).toEqual([]);
  });

  it("keeps Pebble's state mark and no face", () => {
    const kit = kitFromParams({
      shape: "circle",
      eyes: "none",
      mouth: "none",
      accessory: "none",
      mark: "state",
    });
    expect(kit.mark.kind).toBe("state");
    expect(kitProblems(kit, "calm")).toEqual([]);
  });
});

import {
  decodeCompanionSkin,
  KIT_MOVING_POSES,
  kitFromParams,
  type CompanionKit,
} from "@gram/contracts";
import { describe, expect, it } from "vitest";

import { BUILT_IN_SKINS } from "../companion-skin";
import { planMotion } from "./motion";
import { gazeOf } from "./use-gaze";

const kits: [string, CompanionKit][] = BUILT_IN_SKINS.flatMap((skin): [string, CompanionKit][] =>
  skin.renderer.kind === "kit"
    ? [[skin.id, skin.renderer.kit]]
    : skin.renderer.kind === "params"
      ? [[skin.id, kitFromParams(skin.renderer.params)]]
      : [],
);
const levels = ["still", "calm", "lively"] as const;
const KEYS = new Set(["transform", "opacity", "offset", "easing"]);

describe("the kit presets", () => {
  it.each(BUILT_IN_SKINS.map((s) => [s.id, s] as const))(
    "%s decodes strictly with no problems",
    (_, skin) => {
      const decoded = decodeCompanionSkin(JSON.parse(JSON.stringify(skin)));
      expect(decoded.ok ? [] : decoded.problems).toEqual([]);
    },
  );
});

describe("the motion plan", () => {
  it.each(kits)("%s holds still at rest and in still, loops only while working", (_, kit) => {
    for (const level of levels) {
      const idle = planMotion(kit, level, "idle");
      expect(idle.oneShots.length + idle.loops.length + Object.keys(idle.settles).length).toBe(0);
      for (const pose of KIT_MOVING_POSES) {
        const plan = planMotion(kit, level, pose);
        if (level === "still") expect(plan.oneShots.length + plan.loops.length).toBe(0);
        if (pose !== "working") expect(plan.loops).toEqual([]);
        for (const loop of plan.loops) expect(loop.period).toBeGreaterThanOrEqual(1600);
        for (const shot of plan.oneShots) {
          expect(shot.duration).toBeLessThanOrEqual(1520);
          for (const frame of [...shot.frames, ...shot.mirrorFrames])
            for (const key of Object.keys(frame)) expect(KEYS.has(key)).toBe(true);
        }
      }
    }
  });
});

describe("pointer gaze", () => {
  it("follows the pointer inside the eye's limit", () => {
    const eyes = { kind: "ring" as const, size: 1, pupil: 0.5 };
    const far = gazeOf(5000, 0, eyes, 2);
    expect(far.x).toBeCloseTo(1.8, 1);
    expect(far.y).toBe(0);
    expect(gazeOf(0, 0, eyes, 2)).toEqual({ x: 0, y: 0 });
  });
});

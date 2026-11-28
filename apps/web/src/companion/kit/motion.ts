import {
  KIT_PRESET_RULES,
  kitGestureMs,
  kitLoopPeriod,
  kitTracks,
  type CompanionKit,
  type CompanionMotionIntensity,
  type KitBodyKind,
  type KitEasing,
  type KitMovingPose,
  type KitPreset,
  type KitTarget,
  type KitTrack,
} from "@gram/contracts";

import type { AvatarSignals } from "../companion-model";

/** One of the seven poses the kit draws. */
export type KitPose = "idle" | KitMovingPose;

/** The pose `signals` show: a state outranks the hover and listening signals. */
export const poseOf = (s: AvatarSignals): KitPose =>
  s.state !== "idle" ? s.state : s.listening ? "listening" : s.hover ? "hover" : "idle";

/** What a motion turns and scales about: the body's centre, its foot, or the part's own pivot. */
export type KitPivot = "centre" | "foot" | "own";

/** A one-shot animation to play on entering a pose, through the Web Animations API. */
export interface KitOneShot {
  readonly target: KitTarget;
  readonly layer: "pose" | "motion";
  readonly frames: Keyframe[];
  /** The frames mirrored, for the left half of a paired accessory. */
  readonly mirrorFrames: Keyframe[];
  readonly duration: number;
  /** Holds its last frame until the pose ends: a burst that blooms and fades out. */
  readonly hold: boolean;
  readonly easing: string;
  readonly pivot: KitPivot;
}

const LOOPS = ["breathe", "sway", "glow", "spin", "orbit"] as const;

/** A loop CSS runs on a part while Working, from custom properties. */
export interface KitLoop {
  readonly target: KitTarget;
  readonly name: (typeof LOOPS)[number];
  readonly period: number;
  readonly easing: string;
  readonly vars: Readonly<Record<`--kit-${string}`, string>>;
  readonly pivot: KitPivot;
}

/** Everything a pose does: end poses held, the body it morphs to, one-shots and loops. */
export interface KitMotionPlan {
  readonly settles: Partial<
    Record<
      KitTarget,
      { readonly transform: string; readonly mirror: string; readonly pivot: KitPivot }
    >
  >;
  readonly morph: KitBodyKind | undefined;
  readonly morphMs: number;
  readonly oneShots: readonly KitOneShot[];
  readonly loops: readonly KitLoop[];
}

const EASINGS: Readonly<Record<KitEasing, string>> = {
  linear: "linear",
  "ease-out": "ease-out",
  "ease-in-out": "ease-in-out",
  emphasized: "cubic-bezier(0.22, 1, 0.36, 1)",
  overshoot: "cubic-bezier(0.34, 1.56, 0.64, 1)",
  anticipate: "cubic-bezier(0.36, 0.07, 0.19, 0.97)",
  "steps-1": "steps(1, end)",
  "steps-2": "steps(2, end)",
  "steps-3": "steps(3, end)",
};

/** A kit easing as CSS. */
export const cssEasing = (easing: KitEasing): string => EASINGS[easing];

const n = (value: number) => Math.round(value * 1000) / 1000;

const PIVOTS: Partial<Record<KitPreset, KitPivot>> = {
  squash: "foot",
  hop: "foot",
  shake: "centre",
  glitch: "centre",
  burst: "centre",
  breathe: "foot",
  orbit: "centre",
  bounce: "foot",
  peek: "foot",
  doze: "foot",
  flip: "centre",
};

const pivotOf = (preset: KitPreset, target: KitTarget): KitPivot =>
  PIVOTS[preset] ??
  (target === "stage" || target === "body" || target === "mark" ? "centre" : "own");

/** Keyframes of a gesture or a settle, scaled by `k` (amount) and mirrored by `m`. */
export function presetFrames(preset: KitPreset, k: number, m: number, droopTurn = 6): Keyframe[] {
  const a = (v: number) => n(v * k);
  const s = (v: number) => n(1 + (v - 1) * k);
  const o = (v: number) => n(1 - (1 - v) * k);
  const rest = { transform: "none" };
  switch (preset) {
    case "pop":
      return [
        { transform: "scale(1)" },
        { offset: 0.45, transform: `scale(${s(1.12)})` },
        { transform: "scale(1)" },
      ];
    case "squash":
      return [
        rest,
        { offset: 0.25, transform: `translateY(${a(1.5)}px) scale(${s(1.13)}, ${s(0.88)})` },
        { offset: 0.55, transform: `translateY(${a(-2)}px) scale(${s(0.94)}, ${s(1.09)})` },
        { offset: 0.8, transform: `scale(${s(1.03)}, ${s(0.98)})` },
        rest,
      ];
    case "wobble":
      return [
        rest,
        { offset: 0.2, transform: `translateY(${a(-1.5)}px) rotate(${a(-9) * m}deg)` },
        { offset: 0.45, transform: `rotate(${a(8) * m}deg)` },
        { offset: 0.7, transform: `rotate(${a(-4) * m}deg)` },
        { offset: 0.85, transform: `rotate(${a(2) * m}deg)` },
        rest,
      ];
    case "hop":
      return [
        rest,
        { offset: 0.18, transform: `translateY(${a(-4)}px) scale(${s(0.95)}, ${s(1.07)})` },
        { offset: 0.36, transform: `translateY(${a(0.5)}px) scale(${s(1.08)}, ${s(0.92)})` },
        { offset: 0.58, transform: `translateY(${a(-2.5)}px) scale(${s(0.97)}, ${s(1.04)})` },
        { offset: 0.78, transform: `translateY(${a(0.2)}px) scale(${s(1.03)}, ${s(0.97)})` },
        rest,
      ];
    case "shake":
      return [
        rest,
        { offset: 0.2, transform: `translateX(${a(-2.5) * m}px)` },
        { offset: 0.45, transform: `translateX(${a(2.5) * m}px)` },
        { offset: 0.7, transform: `translateX(${a(-1.5) * m}px)` },
        { offset: 0.88, transform: `translateX(${a(1) * m}px)` },
        rest,
      ];
    case "glitch":
      return [
        { transform: "none", opacity: 1 },
        {
          offset: 0.16,
          transform: `translate(${a(-2.5) * m}px, 0px) skewX(${a(-6)}deg)`,
          opacity: o(0.45),
        },
        {
          offset: 0.34,
          transform: `translate(${a(2.5) * m}px, ${a(-1)}px) skewX(${a(5)}deg)`,
          opacity: 1,
        },
        { offset: 0.52, transform: `translate(${a(-2) * m}px, ${a(1)}px)`, opacity: o(0.55) },
        { offset: 0.72, transform: `translate(${a(1.5) * m}px, 0px)`, opacity: o(0.9) },
        { transform: "none", opacity: 1 },
      ];
    case "flick":
      return [
        rest,
        { offset: 0.3, transform: `rotate(${a(14) * m}deg)` },
        { offset: 0.65, transform: `rotate(${a(-4) * m}deg)` },
        rest,
      ];
    case "burst":
      return [
        { transform: "scale(0.55)", opacity: 0 },
        { offset: 0.4, transform: `rotate(${a(18) * m}deg) scale(${s(1.14)})`, opacity: 1 },
        { transform: `rotate(${a(32) * m}deg) scale(${s(1.26)})`, opacity: 0 },
      ];
    case "tilt":
      return [
        rest,
        { offset: 0.6, transform: `rotate(${a(10) * m}deg)` },
        { transform: `rotate(${a(8) * m}deg)` },
      ];
    case "perk":
      return [
        rest,
        {
          offset: 0.6,
          transform: `translateY(${a(-1.6)}px) rotate(${a(-16) * m}deg) scale(${s(1.07)})`,
        },
        { transform: `translateY(${a(-1.2)}px) rotate(${a(-12) * m}deg) scale(${s(1.04)})` },
      ];
    case "droop":
      return [rest, { transform: `translateY(${a(1.5)}px) rotate(${a(droopTurn) * m}deg)` }];
    case "look":
      return [
        rest,
        { offset: 0.2, transform: `translateX(${a(-1.8) * m}px)` },
        { offset: 0.45, transform: `translateX(${a(-1.8) * m}px)` },
        { offset: 0.65, transform: `translateX(${a(1.8) * m}px)` },
        { offset: 0.85, transform: `translateX(${a(1.8) * m}px)` },
        rest,
      ];
    case "squint":
      return [rest, { transform: `scale(${s(1.06)}, ${s(0.5)})` }];
    case "surprise":
      return [
        rest,
        { offset: 0.35, transform: `scale(${s(1.32)})` },
        { offset: 0.7, transform: `scale(${s(1.18)})` },
        rest,
      ];
    case "roll":
      return [
        rest,
        { offset: 0.2, transform: `translate(${a(1.4) * m}px, ${a(-1.2)}px)` },
        { offset: 0.4, transform: `translate(0px, ${a(-1.8)}px)` },
        { offset: 0.6, transform: `translate(${a(-1.4) * m}px, ${a(-1.2)}px)` },
        { offset: 0.8, transform: `translate(${a(-0.6) * m}px, ${a(0.4)}px)` },
        rest,
      ];
    case "blink2":
      return [
        rest,
        { offset: 0.18, transform: "scaleY(0.1)" },
        { offset: 0.36, transform: "none" },
        { offset: 0.54, transform: "scaleY(0.1)" },
        { offset: 0.72, transform: "none" },
        rest,
      ];
    case "wiggle":
      return [
        rest,
        { offset: 0.15, transform: `rotate(${a(-7) * m}deg)` },
        { offset: 0.35, transform: `rotate(${a(7) * m}deg)` },
        { offset: 0.55, transform: `rotate(${a(-5) * m}deg)` },
        { offset: 0.75, transform: `rotate(${a(4) * m}deg)` },
        rest,
      ];
    case "peek":
      return [
        rest,
        { offset: 0.3, transform: `translateY(${a(7)}px) scale(${s(1.04)}, ${s(0.9)})` },
        { offset: 0.55, transform: `translateY(${a(7)}px) scale(${s(1.04)}, ${s(0.9)})` },
        { offset: 0.8, transform: `translateY(${a(-2)}px) scale(${s(0.97)}, ${s(1.05)})` },
        rest,
      ];
    case "flip":
      return [
        rest,
        { offset: 0.25, transform: `translateY(${a(-3)}px) scale(${s(0.6)}, 1)` },
        { offset: 0.5, transform: `translateY(${a(-4)}px) scale(${-1 * m}, 1)` },
        { offset: 0.75, transform: `translateY(${a(-3)}px) scale(${s(0.6)}, 1)` },
        rest,
      ];
    case "bounce":
      return [
        rest,
        { offset: 0.15, transform: `translateY(${a(-4)}px) scale(${s(0.96)}, ${s(1.05)})` },
        { offset: 0.3, transform: `translateY(0px) scale(${s(1.06)}, ${s(0.94)})` },
        { offset: 0.45, transform: `translateY(${a(-2.6)}px)` },
        { offset: 0.6, transform: `translateY(0px) scale(${s(1.04)}, ${s(0.96)})` },
        { offset: 0.75, transform: `translateY(${a(-1.2)}px)` },
        rest,
      ];
    case "doze":
      return [
        rest,
        { offset: 0.3, transform: `translateY(${a(0.8)}px) rotate(${a(7) * m}deg)` },
        { offset: 0.7, transform: `translateY(${a(0.8)}px) rotate(${a(-5) * m}deg)` },
        rest,
      ];
    case "wave":
      return [
        rest,
        { offset: 0.15, transform: `rotate(${a(-16) * m}deg)` },
        { offset: 0.35, transform: `rotate(${a(10) * m}deg)` },
        { offset: 0.55, transform: `rotate(${a(-14) * m}deg)` },
        { offset: 0.75, transform: `rotate(${a(6) * m}deg)` },
        rest,
      ];
    default:
      return [];
  }
}

const amount = (track: KitTrack, level: CompanionMotionIntensity) =>
  track.intensity * (level === "lively" ? 1 : 0.6);

/**
 * What `pose` does for `kit` at a skin intensity. Still plans only the end poses and the morph,
 * with no one-shots and no loops. Loops are planned only for Working.
 */
export function planMotion(
  kit: CompanionKit,
  level: CompanionMotionIntensity,
  pose: KitPose,
): KitMotionPlan {
  const settles: Partial<
    Record<KitTarget, { transform: string; mirror: string; pivot: KitPivot }>
  > = {};
  const oneShots: KitOneShot[] = [];
  const loops: KitLoop[] = [];
  let morph: KitBodyKind | undefined;
  let morphMs = 0;
  if (pose === "idle") return { settles, morph, morphMs, oneShots, loops };
  const calm = level === "calm";
  for (const track of kitTracks(kit, pose)) {
    if (track.preset === "none") continue;
    const rule = KIT_PRESET_RULES[track.preset];
    if (!rule.poses.includes(pose)) continue;
    const k = amount(track, level);
    const m = track.flip === true ? -1 : 1;
    const easing = cssEasing(track.easing ?? rule.easing);
    const pivot = pivotOf(track.preset, track.target);
    if (track.preset === "morph") {
      morph = track.morphTo;
      morphMs = kitGestureMs(track, calm);
      continue;
    }
    if (rule.type === "settle") {
      const turn = track.target === "accessory" ? 28 : 6;
      const frames = presetFrames(track.preset, k, m, turn);
      const mirrorFrames = presetFrames(track.preset, k, -m, turn);
      const end = frames.at(-1)?.transform;
      const mirror = mirrorFrames.at(-1)?.transform;
      if (typeof end === "string" && typeof mirror === "string")
        settles[track.target] = { transform: end, mirror, pivot };
      if (level !== "still")
        oneShots.push({
          target: track.target,
          layer: "pose",
          frames,
          mirrorFrames,
          duration: kitGestureMs(track, calm),
          easing,
          hold: false,
          pivot,
        });
      continue;
    }
    if (level === "still") continue;
    if (rule.type === "gesture") {
      oneShots.push({
        target: track.target,
        layer: "motion",
        frames: presetFrames(track.preset, k, m),
        mirrorFrames: presetFrames(track.preset, k, -m),
        duration: kitGestureMs(track, calm),
        easing,
        hold: track.preset === "burst",
        pivot,
      });
      continue;
    }
    if (pose !== "working") continue;
    const s = (v: number) => n(1 + (v - 1) * k);
    const vars: Record<`--kit-${string}`, string> = {
      "--kit-period": `${Math.round(kitLoopPeriod(track, calm))}ms`,
      "--kit-ease": easing,
    };
    if (track.preset === "breathe") {
      vars["--kit-sx"] = String(s(1.03));
      vars["--kit-sy"] = String(s(0.97));
    } else if (track.preset === "sway") vars["--kit-rot"] = `${n(12 * k * m)}deg`;
    else if (track.preset === "glow") vars["--kit-op"] = String(n(1 - 0.45 * k));
    else vars["--kit-rot"] = `${360 * m}deg`;
    loops.push({
      target: track.target,
      name: LOOPS.find((name) => name === track.preset) ?? "orbit",
      period: kitLoopPeriod(track, calm),
      easing,
      vars,
      pivot,
    });
  }
  return { settles, morph, morphMs, oneShots, loops };
}

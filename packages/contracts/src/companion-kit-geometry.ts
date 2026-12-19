import {
  KIT_BOUNDS,
  type KitAccessory,
  type KitAccessoryKind,
  type KitBody,
  type KitBodyKind,
  type KitBrows,
  type KitEyeKind,
  type KitEyes,
  type KitMouth,
} from "./companion-kit.ts";

/** A box in viewBox units. */
export interface KitBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** A point in viewBox units. */
export interface KitPoint {
  readonly x: number;
  readonly y: number;
}

const D = KIT_BOUNDS;

const KIND_ASPECT: Partial<Record<KitBodyKind, number>> = { pill: 0.78, egg: 0.86 };

/** The body's footprint: its centre, size and box, before its tilt. */
export interface KitBodyBox extends KitBox {
  readonly cx: number;
  readonly cy: number;
  readonly w: number;
  readonly h: number;
}

/** Where a body of `body`'s parameters sits, drawn as `kind` (its own unless it morphs). */
export function kitBodyBox(body: KitBody, kind: KitBodyKind = body.kind): KitBodyBox {
  const h = 36 * (body.scale ?? D.body.scale.default);
  const w = Math.min(38, h * (body.aspect ?? D.body.aspect.default) * (KIND_ASPECT[kind] ?? 1));
  const cx = 20;
  const cy = 20 + (body.y ?? D.body.y.default);
  return { cx, cy, w, h, left: cx - w / 2, right: cx + w / 2, top: cy - h / 2, bottom: cy + h / 2 };
}

/** The point the crown accessories stand on. */
export const kitCrown = (body: KitBody): KitPoint => ({ x: 20, y: kitBodyBox(body).top });

/** The eyes' two centres, left first. A visor draws one slit between them. */
export function kitEyeCentres(eyes: KitEyes): readonly [KitPoint, KitPoint] {
  const spacing = eyes.spacing ?? D.eyes.spacing.default;
  const x = 20 + (eyes.x ?? D.eyes.x.default);
  const y = 17 + (eyes.y ?? D.eyes.y.default);
  return [
    { x: x - spacing / 2, y },
    { x: x + spacing / 2, y },
  ];
}

/** Half the width and height of one eye of `kind`. */
export function kitEyeHalf(
  eyes: KitEyes,
  kind: KitEyeKind = eyes.kind,
): { readonly w: number; readonly h: number } {
  const s = eyes.size ?? D.eyes.size.default;
  const stroke = eyes.stroke ?? D.eyes.stroke.default;
  switch (kind) {
    case "none":
      return { w: 0, h: 0 };
    case "dot":
      return { w: 2.6 * s, h: 2.6 * s };
    case "oval":
      return { w: 2 * s, h: 3.2 * s };
    case "glint":
      return { w: 2.8 * s, h: 2.8 * s };
    case "ring":
      return { w: 4.2 * s, h: 4.2 * s };
    case "line":
      return { w: 3 * s, h: stroke / 2 };
    case "arc":
      return { w: 3 * s + stroke / 2, h: 1.75 * s + stroke / 2 };
    case "sleepy":
      return { w: 2.8 * s, h: 1.4 * s };
    case "visor":
      return { w: ((eyes.spacing ?? D.eyes.spacing.default) + 10 * s) / 4, h: 3 * s };
  }
}

/** The pupil's or scanner's radius, for ring and visor eyes. */
export const kitPupilRadius = (eyes: KitEyes): number =>
  4.2 * (eyes.size ?? D.eyes.size.default) * (eyes.pupil ?? D.eyes.pupil.default);

/** How far the eyes may follow the pointer on each axis: the range, clamped to what each kind fits. */
export function kitGazeLimit(eyes: KitEyes, range: number): KitPoint {
  const s = eyes.size ?? D.eyes.size.default;
  const r = Math.min(2, Math.max(0, range));
  if (eyes.kind === "ring") {
    const fit = Math.max(0, 4.2 * s - kitPupilRadius(eyes) - 0.3);
    return { x: Math.min(r, fit), y: Math.min(r, fit) };
  }
  if (eyes.kind === "visor")
    return { x: r, y: Math.min(r, Math.max(0, 3 * s - kitPupilRadius(eyes) - 0.1)) };
  return { x: r, y: r };
}

/** Moves a gaze vector inside its limits, as an ellipse. */
export function kitClampGaze(vector: KitPoint, limit: KitPoint): KitPoint {
  if (limit.x <= 0 || limit.y <= 0) return { x: 0, y: 0 };
  const length = Math.hypot(vector.x / limit.x, vector.y / limit.y);
  return length <= 1 ? vector : { x: vector.x / length, y: vector.y / length };
}

/** The box the eyes cover. */
export function kitEyesBox(eyes: KitEyes, kind: KitEyeKind = eyes.kind): KitBox | undefined {
  if (kind === "none") return undefined;
  const [l, r] = kitEyeCentres(eyes);
  const half = kitEyeHalf(eyes, kind);
  if (kind === "visor") {
    const s = eyes.size ?? D.eyes.size.default;
    const w = (r.x - l.x + 10 * s) / 2;
    const cx = (l.x + r.x) / 2;
    return { left: cx - w, right: cx + w, top: l.y - half.h, bottom: l.y + half.h };
  }
  return { left: l.x - half.w, right: r.x + half.w, top: l.y - half.h, bottom: l.y + half.h };
}

/** Where the brows sit: the height of their centre line. */
export const kitBrowY = (eyes: KitEyes, brows: KitBrows): number =>
  kitEyeCentres(eyes)[0].y -
  Math.max(kitEyeHalf(eyes).h, 1.4) -
  2.5 +
  (brows.y ?? D.brows.y.default);

/** The box the brows cover. */
export function kitBrowsBox(eyes: KitEyes, brows: KitBrows | undefined): KitBox | undefined {
  if (brows === undefined || brows.kind === "none") return undefined;
  const [l, r] = kitEyeCentres(eyes);
  const half = 3 * (brows.size ?? D.brows.size.default);
  const y = kitBrowY(eyes, brows);
  return { left: l.x - half, right: r.x + half, top: y - 2.2, bottom: y + 1.6 };
}

/** The mouth's centre. */
export const kitMouthCentre = (mouth: KitMouth): KitPoint => ({
  x: 20 + (mouth.x ?? D.mouth.x.default),
  y: 26 + (mouth.y ?? D.mouth.y.default),
});

/** The box the mouth covers. */
export function kitMouthBox(mouth: KitMouth): KitBox | undefined {
  if (mouth.kind === "none") return undefined;
  const c = kitMouthCentre(mouth);
  const w = (mouth.kind === "o" ? 2.2 : mouth.kind === "grin" ? 6 : 5) * (mouth.width ?? 1);
  return { left: c.x - w, right: c.x + w, top: c.y - 2.5, bottom: c.y + 4.5 };
}

const ACCESSORY_EXTENT: Readonly<Record<KitAccessoryKind, KitBox>> = {
  antenna: { left: -2.4, top: -9.9, right: 2.4, bottom: 0 },
  leaf: { left: -0.5, top: -7.9, right: 14, bottom: 1 },
  ears: { left: -15, top: -9, right: 15, bottom: 10 },
  horns: { left: -12, top: -8, right: 12, bottom: 2 },
  cap: { left: -11, top: -6, right: 15, bottom: 4 },
  halo: { left: -9, top: -7.5, right: 9, bottom: -2.5 },
  bow: { left: 4, top: 0, right: 14, bottom: 6 },
  headphones: { left: -19.5, top: -16, right: 19.5, bottom: 5 },
  orbit: { left: -23.3, top: -23.3, right: 23.3, bottom: 23.3 },
  motes: { left: -22.6, top: -22.6, right: 22.6, bottom: 22.6 },
};

/** The point an accessory hangs from, and turns and scales about. */
export function kitAccessoryAnchor(accessory: KitAccessory, body: KitBody): KitPoint {
  const box = kitBodyBox(body);
  switch (accessory.kind) {
    case "headphones":
    case "orbit":
    case "motes":
      return { x: box.cx, y: box.cy };
    default:
      return { x: 20, y: box.top };
  }
}

/** The SVG transform that places an accessory: its offset, its tilt and scale about its anchor. */
export function kitAccessoryTransform(accessory: KitAccessory, body: KitBody): string {
  const a = kitAccessoryAnchor(accessory, body);
  const s = accessory.scale ?? D.accessory.scale.default;
  const tilt = accessory.tilt ?? D.accessory.tilt.default;
  const x = accessory.x ?? D.accessory.x.default;
  const y = accessory.y ?? D.accessory.y.default;
  return `translate(${kitRound(a.x + x)} ${kitRound(a.y + y)}) rotate(${tilt}) scale(${s})`;
}

/** The box an accessory covers, tilt included, in viewBox units. */
export function kitAccessoryBox(accessory: KitAccessory, body: KitBody): KitBox {
  const a = kitAccessoryAnchor(accessory, body);
  const s = accessory.scale ?? D.accessory.scale.default;
  const round = accessory.kind === "orbit" || accessory.kind === "motes";
  const tilt = round ? 0 : ((accessory.tilt ?? 0) * Math.PI) / 180;
  const extent = ACCESSORY_EXTENT[accessory.kind];
  const corners = [
    [extent.left, extent.top],
    [extent.right, extent.top],
    [extent.left, extent.bottom],
    [extent.right, extent.bottom],
  ].map(([px = 0, py = 0]) => ({
    x: a.x + (accessory.x ?? 0) + s * (px * Math.cos(tilt) - py * Math.sin(tilt)),
    y: a.y + (accessory.y ?? 0) + s * (px * Math.sin(tilt) + py * Math.cos(tilt)),
  }));
  return {
    left: Math.min(...corners.map((p) => p.x)),
    right: Math.max(...corners.map((p) => p.x)),
    top: Math.min(...corners.map((p) => p.y)),
    bottom: Math.max(...corners.map((p) => p.y)),
  };
}

/** A number rounded for an SVG attribute. */
export const kitRound = (value: number): number => Math.round(value * 100) / 100;

const lerp = (from: number, to: number, t: number) => from + (to - from) * t;

function roundedPolygon(points: readonly KitPoint[], radius: number): string {
  const n = points.length;
  const parts: string[] = [];
  for (let i = 0; i < n; i += 1) {
    const prev = points[(i + n - 1) % n]!;
    const here = points[i]!;
    const next = points[(i + 1) % n]!;
    const toPrev = Math.hypot(prev.x - here.x, prev.y - here.y);
    const toNext = Math.hypot(next.x - here.x, next.y - here.y);
    const r = Math.min(radius, toPrev / 2, toNext / 2);
    const a = {
      x: here.x + ((prev.x - here.x) * r) / toPrev,
      y: here.y + ((prev.y - here.y) * r) / toPrev,
    };
    const c = {
      x: here.x + ((next.x - here.x) * r) / toNext,
      y: here.y + ((next.y - here.y) * r) / toNext,
    };
    parts.push(
      `${i === 0 ? "M" : "L"}${kitRound(a.x)} ${kitRound(a.y)}Q${kitRound(here.x)} ${kitRound(here.y)} ${kitRound(c.x)} ${kitRound(c.y)}`,
    );
  }
  return `${parts.join("")}Z`;
}

function roundedRect(box: KitBodyBox, rx: number): string {
  const r = Math.min(rx, box.w / 2, box.h / 2);
  const { left: l, top: t, right: rt, bottom: bt } = box;
  return (
    `M${kitRound(l + r)} ${kitRound(t)}H${kitRound(rt - r)}A${kitRound(r)} ${kitRound(r)} 0 0 1 ${kitRound(rt)} ${kitRound(t + r)}` +
    `V${kitRound(bt - r)}A${kitRound(r)} ${kitRound(r)} 0 0 1 ${kitRound(rt - r)} ${kitRound(bt)}H${kitRound(l + r)}` +
    `A${kitRound(r)} ${kitRound(r)} 0 0 1 ${kitRound(l)} ${kitRound(bt - r)}V${kitRound(t + r)}A${kitRound(r)} ${kitRound(r)} 0 0 1 ${kitRound(l + r)} ${kitRound(t)}Z`
  );
}

const BLOB_WAVE = [0.04, -0.05, 0.06, -0.03, 0.05, -0.06, 0.03, -0.04];

function blob(box: KitBodyBox, roundness: number): string {
  const amp = (1 - roundness) * 1.6;
  const points = BLOB_WAVE.map((wave, i) => {
    const angle = (i * Math.PI) / 4 - Math.PI / 2;
    const k = 1 + wave * amp;
    return {
      x: box.cx + Math.cos(angle) * (box.w / 2) * k,
      y: box.cy + Math.sin(angle) * (box.h / 2) * k,
    };
  });
  const n = points.length;
  let d = `M${kitRound(points[0]!.x)} ${kitRound(points[0]!.y)}`;
  for (let i = 0; i < n; i += 1) {
    const p0 = points[(i + n - 1) % n]!;
    const p1 = points[i]!;
    const p2 = points[(i + 1) % n]!;
    const p3 = points[(i + 2) % n]!;
    const c1 = { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 };
    const c2 = { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 };
    d += `C${kitRound(c1.x)} ${kitRound(c1.y)} ${kitRound(c2.x)} ${kitRound(c2.y)} ${kitRound(p2.x)} ${kitRound(p2.y)}`;
  }
  return `${d}Z`;
}

/** The body's outline as a path, drawn as `kind`, before its tilt. */
export function kitBodyPath(body: KitBody, kind: KitBodyKind = body.kind): string {
  const box = kitBodyBox(body, kind);
  const r = body.roundness ?? D.body.roundness.default;
  switch (kind) {
    case "circle": {
      const rx = kitRound(box.w / 2);
      const ry = kitRound(box.h / 2);
      return `M${kitRound(box.left)} ${kitRound(box.cy)}A${rx} ${ry} 0 1 1 ${kitRound(box.right)} ${kitRound(box.cy)}A${rx} ${ry} 0 1 1 ${kitRound(box.left)} ${kitRound(box.cy)}Z`;
    }
    case "squircle":
      return roundedRect(box, lerp(6, 14, r));
    case "square":
      return roundedRect(box, lerp(0, 8, r));
    case "pill":
      return roundedRect(box, Math.min(box.w, box.h) / 2);
    case "blob":
      return blob(box, r);
    case "diamond":
      return roundedPolygon(
        [
          { x: box.cx, y: box.top },
          { x: box.right, y: box.cy },
          { x: box.cx, y: box.bottom },
          { x: box.left, y: box.cy },
        ],
        lerp(2, 10, r),
      );
    case "hexagon": {
      const qy = box.h / 4;
      return roundedPolygon(
        [
          { x: box.cx, y: box.top },
          { x: box.right, y: box.top + qy },
          { x: box.right, y: box.bottom - qy },
          { x: box.cx, y: box.bottom },
          { x: box.left, y: box.bottom - qy },
          { x: box.left, y: box.top + qy },
        ],
        lerp(0, 5, r),
      );
    }
    case "egg": {
      const y0 = box.top + 0.58 * box.h;
      const rxTop = (box.w / 2) * lerp(0.72, 1, r);
      const up = 0.58 * box.h * 0.55;
      const down = 0.42 * box.h * 0.55;
      return (
        `M${kitRound(box.left)} ${kitRound(y0)}C${kitRound(box.left)} ${kitRound(y0 + down)} ${kitRound(box.cx - (box.w / 2) * 0.55)} ${kitRound(box.bottom)} ${kitRound(box.cx)} ${kitRound(box.bottom)}` +
        `C${kitRound(box.cx + (box.w / 2) * 0.55)} ${kitRound(box.bottom)} ${kitRound(box.right)} ${kitRound(y0 + down)} ${kitRound(box.right)} ${kitRound(y0)}` +
        `C${kitRound(box.right)} ${kitRound(y0 - up)} ${kitRound(box.cx + rxTop * 0.55)} ${kitRound(box.top)} ${kitRound(box.cx)} ${kitRound(box.top)}` +
        `C${kitRound(box.cx - rxTop * 0.55)} ${kitRound(box.top)} ${kitRound(box.left)} ${kitRound(y0 - up)} ${kitRound(box.left)} ${kitRound(y0)}Z`
      );
    }
  }
}

/** The pivots motion turns and scales about: the body's centre, its foot, and each part's own. */
export function kitPivots(
  body: KitBody,
  eyes: KitEyes,
  mouth: KitMouth,
): {
  readonly centre: KitPoint;
  readonly foot: KitPoint;
  readonly eyes: KitPoint;
  readonly mouth: KitPoint;
} {
  const box = kitBodyBox(body);
  const [l, r] = kitEyeCentres(eyes);
  return {
    centre: { x: box.cx, y: box.cy },
    foot: { x: box.cx, y: box.bottom },
    eyes: { x: (l.x + r.x) / 2, y: l.y },
    mouth: kitMouthCentre(mouth),
  };
}

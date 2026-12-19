import type { CompanionMotionIntensity } from "@gram/contracts";
import { useRef } from "react";

import { useRepeatingTimeout } from "@/lib/timers";

import { nextBlinkDelay, type AvatarSignals } from "./companion-model";
import type { FaceRoles } from "./avatar-face";

type Tone = "ink" | "accent" | "needs" | "danger";
type Anim = "orbit" | "wave" | "talk" | "mark" | "blush";
type DotPose = "idle" | "listening" | "working" | "reply" | "needs" | "error";

interface Lit {
  readonly tone?: Tone;
  readonly scale?: number;
  readonly anim?: Anim;
  readonly delay?: number;
  readonly head?: boolean;
  readonly eye?: boolean;
}

const N = 9;
const MID = 4;
const PITCH = 40 / (N + 0.6);
const EDGE = (40 - PITCH * (N - 1)) / 2;
const LIT_R = 1.6 * (PITCH / 4.3);
const GHOST_R = 0.72 * (PITCH / 4.3);
const ORBIT_MS = 1400;

const SMALL = 5;
const SMALL_PITCH = 40 / (SMALL + 0.6);
const SMALL_EDGE = (40 - SMALL_PITCH * (SMALL - 1)) / 2;

const key = (x: number, y: number) => `${x},${y}`;

const corner = (x: number, y: number, n: number) =>
  (x === 0 || x === n - 1) && (y === 0 || y === n - 1);

const RIM: readonly (readonly [number, number])[] = (() => {
  const cells: [number, number, number][] = [];
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++)
      if (!corner(x, y, N) && (x === 0 || y === 0 || x === N - 1 || y === N - 1))
        cells.push([x, y, Math.atan2(y - MID, x - MID)]);
  return cells.toSorted((a, b) => a[2] - b[2]).map(([x, y]) => [x, y] as const);
})();

const eyes = (cells: readonly (readonly [number, number])[]): [string, Lit][] =>
  cells.map(([x, y]) => [key(x, y), { eye: true }]);

const lit = (cells: readonly (readonly [number, number])[]): [string, Lit][] =>
  cells.map(([x, y]) => [key(x, y), {}]);

const BLUSH: [string, Lit][] = [
  [key(1, 6), { anim: "blush" }],
  [key(7, 6), { anim: "blush" }],
];

const FACES: Record<DotPose, () => ReadonlyMap<string, Lit>> = {
  idle: () =>
    new Map([
      ...eyes([
        [2, 3],
        [2, 4],
        [6, 3],
        [6, 4],
      ]),
      ...lit([
        [3, 6],
        [4, 7],
        [5, 6],
      ]),
      ...BLUSH,
    ]),
  listening: () =>
    new Map([
      ...eyes([
        [2, 2],
        [2, 3],
        [2, 4],
        [6, 2],
        [6, 3],
        [6, 4],
      ]),
      ...lit([[4, 6]]),
      ...BLUSH,
      ...RIM.filter(([, y]) => y === N - 1).map(([x, y]): [string, Lit] => [
        key(x, y),
        { anim: "wave", delay: Math.abs(x - MID) * 160, scale: 0.8 },
      ]),
    ]),
  working: () => {
    const face = new Map<string, Lit>(
      lit([
        [3, 2],
        [3, 3],
        [7, 2],
        [7, 3],
        [4, 6],
        [5, 6],
      ]),
    );
    RIM.forEach(([x, y], i) => {
      if (face.has(key(x, y))) return;
      face.set(key(x, y), {
        tone: "accent",
        anim: "orbit",
        scale: 0.9,
        delay: Math.round(-ORBIT_MS + (i / RIM.length) * ORBIT_MS),
        head: i >= RIM.length - 4,
      });
    });
    return face;
  },
  reply: () =>
    new Map([
      ...lit([
        [1, 4],
        [2, 3],
        [3, 4],
        [5, 4],
        [6, 3],
        [7, 4],
      ]),
      ...BLUSH,
      ...[
        [3, 6, 0],
        [4, 6, 260],
        [5, 6, 120],
        [4, 7, 380],
      ].map(([x, y, delay]): [string, Lit] => [key(x!, y!), { anim: "talk", delay: delay! }]),
    ]),
  needs: () =>
    new Map([
      ...eyes([
        [3, 2],
        [3, 3],
        [3, 4],
        [6, 2],
        [6, 3],
        [6, 4],
      ]),
      ...lit([
        [4, 6],
        [5, 6],
      ]),
      ...BLUSH,
      [key(7, 1), { tone: "needs", scale: 1.5, anim: "mark" }],
    ]),
  error: () =>
    new Map([
      ...lit([
        [1, 3],
        [2, 4],
        [3, 3],
        [5, 3],
        [6, 4],
        [7, 3],
        [3, 7],
        [4, 6],
        [5, 7],
      ]),
      [key(7, 1), { tone: "danger", scale: 1.5 }],
    ]),
};

const SMALL_FACE: [string, Lit][] = [
  ...eyes([
    [1, 1],
    [1, 2],
    [3, 1],
    [3, 2],
  ]),
  ...lit([[2, 3]]),
];
const SMALL_FACES: Partial<Record<DotPose, ReadonlyMap<string, Lit>>> = {
  needs: new Map([...SMALL_FACE, [key(4, 0), { tone: "needs", scale: 1.3 }]]),
  error: new Map([...SMALL_FACE, [key(4, 0), { tone: "danger", scale: 1.3 }]]),
};
const SMALL_IDLE: ReadonlyMap<string, Lit> = new Map(SMALL_FACE);

const FACE_CACHE = new Map<DotPose, ReadonlyMap<string, Lit>>();
const faceOf = (pose: DotPose) => {
  let face = FACE_CACHE.get(pose);
  if (face === undefined) {
    face = FACES[pose]();
    FACE_CACHE.set(pose, face);
  }
  return face;
};

/** The pose the dots show: what holds first, then listening or hover over idle. */
export const dotPoseOf = (signals: AvatarSignals): DotPose =>
  signals.state !== "idle"
    ? signals.state
    : signals.listening || signals.hover
      ? "listening"
      : "idle";

const toneFill = (tone: Tone, roles: FaceRoles) =>
  tone === "ink"
    ? `var(--${roles.ink})`
    : tone === "accent"
      ? `var(--${roles.accent})`
      : tone === "needs"
        ? "var(--status-needs-mark)"
        : "var(--danger)";

const SMALL_FACE_BELOW_PX = 24;

/**
 * Mote: Gram's dot-matrix figure. A soft square in the body role with a 9×9 grid of dots in the ink
 * role, the lit dots its face (wide eyes, a small smile, two half-lit blush dots) and the rest a
 * faint ghost. Listening opens the eyes and lets the bottom edge breathe, working looks up and away
 * while an accent dot runs the edge, a reply turns the eyes to happy arcs and lights the mouth, an
 * ask looks to the amber corner dot, and a failure squints. Motion is opacity only, in CSS, while Settings → Motion is
 * full and the skin isn't still; a blink now and then dims the eyes.
 */
export function DotFace({
  roles,
  signals,
  size,
  intensity,
}: {
  roles: FaceRoles;
  signals: AvatarSignals;
  size: number;
  intensity: CompanionMotionIntensity;
}) {
  const root = useRef<SVGSVGElement>(null);
  const pose = dotPoseOf(signals);
  const small = size < SMALL_FACE_BELOW_PX;
  const moving = intensity !== "still";
  useRepeatingTimeout(
    moving && !small && (pose === "idle" || pose === "listening"),
    () => nextBlinkDelay(Math.random()),
    () => {
      for (const eye of root.current?.querySelectorAll("[data-dot-eye]") ?? [])
        eye.animate([{ opacity: 1 }, { opacity: 0.2 }, { opacity: 1 }], {
          duration: 180,
          easing: "ease-in-out",
          id: "blink",
        });
    },
  );
  const n = small ? SMALL : N;
  const pitch = small ? SMALL_PITCH : PITCH;
  const edge = small ? SMALL_EDGE : EDGE;
  const face = small ? (SMALL_FACES[pose] ?? SMALL_IDLE) : faceOf(pose);
  const litR = small ? 1.45 * (pitch / 4.3) : LIT_R;
  const dots = [];
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      if (corner(x, y, n)) continue;
      const cx = Math.round((edge + x * pitch) * 100) / 100;
      const cy = Math.round((edge + y * pitch) * 100) / 100;
      const on = face.get(key(x, y));
      if (on === undefined) {
        if (!small)
          dots.push(
            <circle
              key={key(x, y)}
              className="dot-ghost"
              cx={cx}
              cy={cy}
              r={GHOST_R}
              fill={`var(--${roles.ink})`}
            />,
          );
        continue;
      }
      dots.push(
        <circle
          key={key(x, y)}
          data-dot-anim={on.anim}
          data-dot-head={on.head || undefined}
          data-dot-eye={on.eye || undefined}
          style={on.delay === undefined ? undefined : { animationDelay: `${on.delay}ms` }}
          cx={cx}
          cy={cy}
          r={Math.round(litR * (on.scale ?? 1) * 100) / 100}
          fill={toneFill(on.tone ?? "ink", roles)}
        />,
      );
    }
  return (
    <svg
      ref={root}
      aria-hidden
      data-testid="companion-face"
      data-renderer="dots"
      data-state={signals.state}
      data-pose={pose}
      data-intensity={intensity}
      className="companion-face dot-face"
      width={size}
      height={size}
      viewBox="0 0 40 40"
    >
      <rect width={40} height={40} rx={13} fill={`var(--${roles.body})`} />
      {dots}
    </svg>
  );
}

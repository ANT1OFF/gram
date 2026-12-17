import type { ReactElement } from "react";

import type { IdenticonSpec } from "./spec";

/** Where the face sits: the eye centre, half the gap between the eyes, and the mouth line. */
export type PebbleFace = {
  readonly x: number;
  readonly y: number;
  readonly sx: number;
  readonly my: number;
};

export type PebbleShape = {
  /** The body outline, one closed path. */
  readonly d: string;
  readonly face: PebbleFace;
  /** The top of the head, where a hat sits. */
  readonly crown: readonly [number, number];
};

type Point = readonly [number, number];

const fixed = (v: number) => v.toFixed(2);

function catmullRomPath(points: readonly Point[]): string {
  const n = points.length;
  const at = (i: number) => points[((i % n) + n) % n]!;
  let d = `M${fixed(at(0)[0])} ${fixed(at(0)[1])}`;
  for (let i = 0; i < n; i += 1) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6] as const;
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6] as const;
    d += `C${fixed(c1[0])} ${fixed(c1[1])} ${fixed(c2[0])} ${fixed(c2[1])} ${fixed(p2[0])} ${fixed(p2[1])}`;
  }
  return `${d}Z`;
}

function aroundCentre(r: (a: number) => number, n: number, cx = 20, cy = 20.6, turn = 0): Point[] {
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    const q = a + (turn * Math.PI) / 180;
    return [cx + r(a) * Math.cos(q), cy + r(a) * Math.sin(q)] as const;
  });
}

const superellipse = (radius: number, p: number) => (a: number) =>
  radius / (Math.abs(Math.cos(a)) ** p + Math.abs(Math.sin(a)) ** p) ** (1 / p);

const faceTowardPip: PebbleFace = { x: 22.4, y: 17.8, sx: 3.6, my: 23 };

/** The twelve pebble shapes: one smooth closed path each, with where its face and crown sit. */
export const PEBBLES = {
  pebble: {
    d: catmullRomPath(aroundCentre((a) => 11.6 * (1 + 0.1 * Math.cos(2 * a)), 16, 20, 20.6, -18)),
    face: faceTowardPip,
    crown: [18, 9.4],
  },
  stone: {
    d: catmullRomPath(aroundCentre((a) => 11.4 * (1 + 0.11 * Math.cos(3 * a)), 18, 20, 21, -96)),
    face: { ...faceTowardPip, y: 18.8 },
    crown: [19, 8.6],
  },
  bean: {
    d: catmullRomPath(
      aroundCentre(
        (a) => 12 * (1 + 0.14 * Math.cos(2 * a)) - 2.2 * Math.exp(-((a - Math.PI / 2) ** 2) / 0.18),
        28,
        20,
        20.6,
        160,
      ),
    ),
    face: { x: 22.6, y: 18.4, sx: 3.6, my: 23 },
    crown: [20, 9.4],
  },
  bloom: {
    d: catmullRomPath(aroundCentre((a) => 11.2 * (1 + 0.12 * Math.cos(5 * a)), 30, 20, 20.6, 8)),
    face: faceTowardPip,
    crown: [20, 8.4],
  },
  tile: {
    d: catmullRomPath(aroundCentre(superellipse(11.2, 4), 32, 20, 20.6, 12)),
    face: faceTowardPip,
    crown: [18, 8.4],
  },
  hexa: {
    d: catmullRomPath(aroundCentre((a) => 11.8 * (1 + 0.075 * Math.cos(6 * a)), 36, 20, 20.6, 10)),
    face: faceTowardPip,
    crown: [20, 8.4],
  },
  egg: {
    d: catmullRomPath(aroundCentre((a) => 11.2 * (1 + 0.16 * Math.cos(a)), 18, 20.4, 21.2, 118)),
    face: { ...faceTowardPip, y: 18.8 },
    crown: [16, 9],
  },
  dome: {
    d: catmullRomPath([
      [8.4, 28.6],
      [8.6, 19.6],
      [12.6, 11.6],
      [20, 8.6],
      [27.4, 11.6],
      [31.4, 19.6],
      [31.6, 28.6],
      [26, 31.2],
      [14, 31.2],
    ]),
    face: { x: 22.2, y: 18.4, sx: 3.6, my: 23.6 },
    crown: [20, 8.6],
  },
  lens: {
    d: catmullRomPath(aroundCentre((a) => 12.6 * (1 - 0.24 * Math.sin(a) ** 2), 20, 20, 20.6, -24)),
    face: { x: 22, y: 18.8, sx: 3.5, my: 23 },
    crown: [16, 11],
  },
  clover: {
    d: catmullRomPath(aroundCentre((a) => 11.4 * (1 + 0.1 * Math.cos(4 * a)), 28, 20, 20.6, 45)),
    face: faceTowardPip,
    crown: [20, 8.6],
  },
  bun: {
    d: catmullRomPath(
      aroundCentre(superellipse(11.8, 2.6), 28, 20, 21, 0).map(
        ([x, y]) => [x, y < 21 ? 21 - (21 - y) * 0.86 : y] as const,
      ),
    ),
    face: { ...faceTowardPip, y: 18.8 },
    crown: [20, 10.6],
  },
  kite: {
    d: catmullRomPath(
      aroundCentre(
        (a) => 11.6 * (1 + 0.14 * Math.cos(2 * a)) * (1 + 0.06 * Math.cos(a)),
        20,
        20,
        20.6,
        52,
      ),
    ),
    face: { ...faceTowardPip, x: 21.8, y: 18.4 },
    crown: [17, 9.4],
  },
} as const satisfies Record<IdenticonSpec["shape"], PebbleShape>;

/** Each colour's hue angle, for a flat body (`--h`). */
export const PEBBLE_HUE_ANGLES: Record<IdenticonSpec["hue"], number> = {
  red: 22,
  orange: 55,
  yellow: 92,
  lime: 128,
  mint: 165,
  teal: 200,
  sky: 232,
  blue: 262,
  purple: 298,
  pink: 345,
};

const r2 = (v: number) => Math.round(v * 100) / 100;

function oneEye(
  shape: IdenticonSpec["eyes"],
  x: number,
  y: number,
  w: number,
  h: number,
): ReactElement {
  const m = Math.min(w, h);
  switch (shape) {
    case "dot":
      return <ellipse cx={r2(x)} cy={y} rx={r2(2.2 * w)} ry={r2(2.2 * h)} className="i-ink" />;
    case "oval":
      return <ellipse cx={r2(x)} cy={y} rx={r2(1.65 * w)} ry={r2(2.9 * h)} className="i-ink" />;
    case "pill":
      return (
        <rect
          x={r2(x - 1.45 * w)}
          y={r2(y - 2.7 * h)}
          width={r2(2.9 * w)}
          height={r2(5.4 * h)}
          rx={r2(1.45 * m)}
          className="i-ink"
        />
      );
    case "bean":
      return (
        <ellipse
          cx={r2(x)}
          cy={y}
          rx={r2(1.5 * w)}
          ry={r2(2.8 * h)}
          transform={`rotate(16 ${r2(x)} ${y})`}
          className="i-ink"
        />
      );
    case "slit":
      return (
        <rect
          x={r2(x - 0.8 * w)}
          y={r2(y - 3 * h)}
          width={r2(1.6 * w)}
          height={r2(6 * h)}
          rx={r2(0.8 * m)}
          className="i-ink"
        />
      );
    case "block":
      return (
        <rect
          x={r2(x - 1.9 * w)}
          y={r2(y - 2.2 * h)}
          width={r2(3.8 * w)}
          height={r2(4.4 * h)}
          rx={r2(0.8 * m)}
          className="i-ink"
        />
      );
    case "lid": {
      const rx = r2(2.2 * w);
      const ry = r2(2.4 * h);
      return (
        <path
          d={`M${r2(x - rx)} ${r2(y - ry * 0.35)}h${r2(2 * rx)}a${rx} ${ry} 0 0 1 ${r2(-2 * rx)} 0Z`}
          className="i-ink"
        />
      );
    }
    case "seed": {
      const rx = 1.8 * w;
      const ry = 2.9 * h;
      return (
        <path
          d={`M${r2(x)} ${r2(y - ry)}C${r2(x + rx * 0.9)} ${r2(y - ry * 0.35)} ${r2(x + rx)} ${r2(y + ry * 0.2)} ${r2(x + rx)} ${r2(y + ry * 0.35)}a${r2(rx)} ${r2(ry * 0.62)} 0 0 1 ${r2(-2 * rx)} 0C${r2(x - rx)} ${r2(y + ry * 0.2)} ${r2(x - rx * 0.9)} ${r2(y - ry * 0.35)} ${r2(x)} ${r2(y - ry)}Z`}
          className="i-ink"
        />
      );
    }
  }
}

/** Both eyes, sized by the pebble's sizing. */
export function PebbleEyes({
  eyes: shape,
  sizing,
  face: f,
}: {
  readonly eyes: IdenticonSpec["eyes"];
  readonly sizing: IdenticonSpec["sizing"];
  readonly face: PebbleFace;
}) {
  const BOLD = 1.2;
  const pair =
    sizing === "turn"
      ? [
          [f.x - f.sx * 0.95, 1.05, 1.04],
          [f.x + f.sx * 0.92, 0.6, 0.88],
        ]
      : sizing === "odd"
        ? [
            [f.x - f.sx * 1.05, 1.28, 1.22],
            [f.x + f.sx * 1.05, 0.72, 0.72],
          ]
        : [
            [f.x - f.sx, 1, 1],
            [f.x + f.sx, 1, 1],
          ];
  return (
    <>
      {pair.map(([x, w, h], i) => (
        <g key={i}>{oneEye(shape, x!, f.y, w! * BOLD, h! * BOLD)}</g>
      ))}
    </>
  );
}

/** Eyes closed in a droop, for a failed run. */
export function PebbleShutEyes({ face: f }: { readonly face: PebbleFace }) {
  return (
    <>
      <rect
        x={r2(f.x - f.sx - 1.8)}
        y={r2(f.y + 0.6)}
        width="3.6"
        height="1.4"
        rx=".7"
        transform={`rotate(-14 ${r2(f.x - f.sx)} ${r2(f.y + 1.3)})`}
        className="i-ink"
      />
      <rect
        x={r2(f.x + f.sx - 1.8)}
        y={r2(f.y + 0.6)}
        width="3.6"
        height="1.4"
        rx=".7"
        transform={`rotate(14 ${r2(f.x + f.sx)} ${r2(f.y + 1.3)})`}
        className="i-ink"
      />
    </>
  );
}

/** A small frown, for a failed run. */
export function PebbleSadMouth({ face: f }: { readonly face: PebbleFace }) {
  return (
    <path
      d={`M${r2(f.x - 1.5)} ${r2(f.my + 0.8)}q1.5 -1.4 3 0`}
      className="i-inks"
      fill="none"
      strokeWidth="1.1"
      strokeLinecap="round"
    />
  );
}

/**
 * Something the agent wears. Hats are drawn once for a head about 23 wide and moved to the
 * shape's crown; sunglasses follow the eyes.
 */
export function PebbleWear({
  wear,
  shape: k,
}: {
  readonly wear: IdenticonSpec["wear"];
  readonly shape: PebbleShape;
}) {
  const f = k.face;
  const top = `translate(0 ${r2(k.crown[1] - 9.2)})`;
  const L = r2(f.x - f.sx);
  const R = r2(f.x + f.sx * 0.92);
  switch (wear) {
    case "none":
      return null;
    case "cap":
      return (
        <g className="i-wear i-cap" transform={top}>
          <path
            d="M8.3 15.2C7.9 9.2 12.6 5.4 19.4 5.3C26.4 5.2 31.6 8.9 31.5 14.6C27.6 13.2 23.6 12.7 19.6 12.9C15.6 13.1 11.8 13.9 8.3 15.2Z"
            className="i-wa"
          />
          <path
            d="M19.4 5.3C16.4 7.2 15 10 15 13.3C16.5 13 18 12.9 19.6 12.9C19.3 10.2 19.2 7.6 19.4 5.3Z"
            className="i-wc"
          />
          <path
            d="M19.6 12.9C23.7 12.6 30.6 12.3 36.2 13.6C37.4 13.9 37.5 15.4 36.3 15.6C31 16.4 24.6 16.2 19.8 15.3Z"
            className="i-wb"
          />
          <path
            d="M20.6 13.4C25.4 13 30.6 13 35.4 14"
            className="i-wcs"
            fill="none"
            strokeWidth=".55"
            strokeLinecap="round"
          />
          <ellipse cx="19.4" cy="5.5" rx="1.5" ry=".75" className="i-wb" />
        </g>
      );
    case "beanie":
      return (
        <g className="i-wear i-beanie" transform={`translate(0 ${r2(k.crown[1] - 12.3)})`}>
          <path d="M8.6 14C8.4 7.8 13.4 4.8 20 4.8C26.6 4.8 31.6 7.8 31.4 14Z" className="i-wa" />
          <path
            d="M13.2 8.2C14.6 6.6 16.8 5.8 19 5.7"
            className="i-wcs"
            fill="none"
            strokeWidth="1.1"
            strokeLinecap="round"
          />
          <rect x="7.4" y="12.2" width="25.2" height="4.6" rx="2.3" className="i-wb" />
          {[10.4, 13.2, 16, 18.8, 21.6, 24.4, 27.2, 30].map((x) => (
            <rect
              key={x}
              x={r2(x - 0.4)}
              y="13.2"
              width=".8"
              height="2.6"
              rx=".4"
              className="i-wc"
              opacity=".55"
            />
          ))}
        </g>
      );
    case "hardhat":
      return (
        <g className="i-wear i-hardhat" transform={top}>
          <path d="M9.2 14.4C9 8.6 13.4 5 20 5C26.6 5 31 8.6 30.8 14.4Z" className="i-wa" />
          <path
            d="M18.4 5.2C17.9 8 17.9 11 18.2 14.4H21.8C22.1 11 22.1 8 21.6 5.2C20.5 5 19.5 5 18.4 5.2Z"
            className="i-wc"
          />
          <path
            d="M12.6 8.4C13.8 6.9 15.4 6 17 5.6"
            className="i-wcs"
            fill="none"
            strokeWidth="1"
            strokeLinecap="round"
          />
          <path
            d="M6.2 14.6C6.2 13.6 7 13.2 8 13.2H32C33 13.2 33.8 13.6 33.8 14.6C33.8 15.8 33 16.2 32 16.2H8C7 16.2 6.2 15.8 6.2 14.6Z"
            className="i-wb"
          />
        </g>
      );
    case "grad":
      return (
        <g className="i-wear i-grad" transform={top}>
          <path
            d="M11 15C10.8 11.8 11.6 10 12.4 9.4H27.6C28.4 10 29.2 11.8 29 15C26 14 23 13.6 20 13.6C17 13.6 14 14 11 15Z"
            className="i-wb"
          />
          <path d="M7.4 8.6L20 4.4L32.6 8.6L20 12.8Z" className="i-wa" />
          <path d="M7.4 8.6L20 12.8L32.6 8.6V9.5L20 13.7L7.4 9.5Z" className="i-wb" />
          <path
            d="M20 8.5L29.8 9.2V14.4"
            className="i-wts"
            fill="none"
            strokeWidth=".7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path d="M29.1 14.2H30.5L31 17.6H28.6Z" className="i-wt2" />
          <ellipse cx="20" cy="8.5" rx="1.1" ry=".55" className="i-wt" />
        </g>
      );
    case "sunglasses":
      return (
        <g className="i-wear i-sunglasses">
          <path
            d={`M${r2(L - 3.6)} ${r2(f.y - 2.6)}H${r2(L + 3.2)}Q${r2(L + 3.8)} ${r2(f.y - 2.6)} ${r2(L + 3.6)} ${r2(f.y - 2)}L${r2(L + 3)} ${r2(f.y + 0.8)}Q${r2(L + 2.4)} ${r2(f.y + 2.8)} ${L} ${r2(f.y + 2.8)}H${r2(L - 0.8)}Q${r2(L - 3)} ${r2(f.y + 2.8)} ${r2(L - 3.5)} ${r2(f.y + 0.8)}L${r2(L - 4)} ${r2(f.y - 2)}Q${r2(L - 4.1)} ${r2(f.y - 2.6)} ${r2(L - 3.6)} ${r2(f.y - 2.6)}Z`}
            className="i-wa"
          />
          <path
            d={`M${r2(R - 2.9)} ${r2(f.y - 2.6)}H${r2(R + 2.8)}Q${r2(R + 3.3)} ${r2(f.y - 2.6)} ${r2(R + 3.1)} ${r2(f.y - 2)}L${r2(R + 2.6)} ${r2(f.y + 0.8)}Q${r2(R + 2.1)} ${r2(f.y + 2.8)} ${R} ${r2(f.y + 2.8)}H${r2(R - 0.4)}Q${r2(R - 2.3)} ${r2(f.y + 2.8)} ${r2(R - 2.7)} ${r2(f.y + 0.8)}L${r2(R - 3.2)} ${r2(f.y - 2)}Q${r2(R - 3.3)} ${r2(f.y - 2.6)} ${r2(R - 2.9)} ${r2(f.y - 2.6)}Z`}
            className="i-wa"
          />
          <path
            d={`M${r2(L - 3.8)} ${r2(f.y - 2.2)}H${r2(R + 3.2)}`}
            className="i-was"
            fill="none"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
          <path
            d={`M${r2(R + 3)} ${r2(f.y - 2.1)}L${r2(R + 6.6)} ${r2(f.y - 2.8)}`}
            className="i-was"
            fill="none"
            strokeWidth=".9"
            strokeLinecap="round"
          />
          <path
            d={`M${r2(L - 1.8)} ${r2(f.y + 1.6)}L${r2(L + 0.2)} ${r2(f.y - 1.2)}M${r2(R - 1.2)} ${r2(f.y + 1.6)}L${r2(R + 0.6)} ${r2(f.y - 1.2)}`}
            className="i-wg"
            fill="none"
            strokeWidth=".7"
            strokeLinecap="round"
          />
        </g>
      );
  }
}

/** Wear that covers the eyes, so they are not drawn under it. */
export const COVERS_EYES: ReadonlySet<IdenticonSpec["wear"]> = new Set(["sunglasses"]);

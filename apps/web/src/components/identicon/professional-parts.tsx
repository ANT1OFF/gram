import type { ReactElement } from "react";

import type { ProfessionalSpec } from "./spec";

const hexPoints = [0, 1, 2, 3, 4, 5]
  .map((k) => {
    const a = (Math.PI / 3) * k - Math.PI / 2;
    return `${(20 + 10.4 * Math.cos(a)).toFixed(2)} ${(20 + 10.4 * Math.sin(a)).toFixed(2)}`;
  })
  .join("L");

export const MARKS: Readonly<Record<ProfessionalSpec["mark"], ReactElement>> = {
  orbit: (
    <>
      <ellipse
        cx="20"
        cy="20"
        rx="11"
        ry="4.6"
        transform="rotate(-28 20 20)"
        className="i-mks"
        strokeWidth="2"
      />
      <circle cx="20" cy="20" r="4.6" className="i-mk" />
      <circle cx="29.2" cy="14.6" r="2" className="i-mk2" />
    </>
  ),
  rings: (
    <>
      <circle cx="16.4" cy="20" r="6.2" className="i-mks" strokeWidth="2.6" />
      <circle cx="23.6" cy="20" r="6.2" className="i-mk2s" strokeWidth="2.6" />
    </>
  ),
  stack: (
    <>
      <rect x="11" y="11" width="18" height="4.6" rx="2.3" className="i-mk2" />
      <rect x="11" y="17.7" width="18" height="4.6" rx="2.3" className="i-mk" />
      <rect x="11" y="24.4" width="11" height="4.6" rx="2.3" className="i-mk" />
    </>
  ),
  spark: (
    <>
      <path
        d="M20 8.6Q21.3 18.7 31.4 20Q21.3 21.3 20 31.4Q18.7 21.3 8.6 20Q18.7 18.7 20 8.6Z"
        className="i-mk"
      />
      <path
        d="M29 9.4q.4 1.9 2.2 2.3q-1.8.4-2.2 2.3q-.4-1.9-2.2-2.3q1.8-.4 2.2-2.3Z"
        className="i-mk2"
      />
    </>
  ),
  facet: (
    <>
      <path d="M10 18L20 9L30 18Z" className="i-mk2" strokeLinejoin="round" />
      <path d="M10 18H30L20 31Z" className="i-mk" />
    </>
  ),
  rise: (
    <>
      <path d="M9.6 25.4A10.4 10.4 0 0 1 30.4 25.4Z" className="i-mk" />
      <rect x="9.6" y="27.6" width="20.8" height="2.6" rx="1.3" className="i-mk2" />
    </>
  ),
  hex: (
    <>
      <path d={`M${hexPoints}Z`} className="i-mks" strokeWidth="2.4" strokeLinejoin="round" />
      <circle cx="20" cy="20" r="3.4" className="i-mk2" />
    </>
  ),
  nodes: (
    <>
      <path
        d="M13 26.5L20 13.5L27 26.5Z"
        className="i-mks"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <circle cx="13" cy="26.5" r="3.2" className="i-mk" />
      <circle cx="27" cy="26.5" r="3.2" className="i-mk" />
      <circle cx="20" cy="13.5" r="3.2" className="i-mk2" />
    </>
  ),
  leaf: (
    <>
      <path
        d="M10.6 29.4C10.6 17.4 17.6 10.6 29.4 10.6C29.4 22.6 22.4 29.4 10.6 29.4Z"
        className="i-mk"
      />
      <path d="M12.6 27.4L23.4 16.6" className="i-mk2s" strokeWidth="1.7" strokeLinecap="round" />
    </>
  ),
  grid: (
    <>
      <rect x="10.6" y="10.6" width="8.4" height="8.4" rx="2.6" className="i-mk" />
      <rect x="21" y="10.6" width="8.4" height="8.4" rx="2.6" className="i-mk2" />
      <rect x="10.6" y="21" width="8.4" height="8.4" rx="2.6" className="i-mk" />
      <rect x="21" y="21" width="8.4" height="8.4" rx="2.6" className="i-mk" />
    </>
  ),
  wave: (
    <>
      <path
        d="M9.6 16.6q5.2-5.2 10.4 0t10.4 0"
        className="i-mks"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
      <path
        d="M9.6 24.4q5.2-5.2 10.4 0t10.4 0"
        className="i-mk2s"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
    </>
  ),
};

/** A hue, a chroma and how far a muddy tone is lifted. */
export const COLOURS: Readonly<
  Record<ProfessionalSpec["colour"], readonly [number, number, number]>
> = {
  navy: [258, 0.1, 0],
  slate: [240, 0.035, 0],
  teal: [200, 0.075, 0],
  forest: [158, 0.075, 0],
  olive: [118, 0.07, 0.05],
  amber: [74, 0.11, 0.12],
  rust: [38, 0.11, 0.03],
  plum: [330, 0.085, 0],
  indigo: [282, 0.1, 0],
  graphite: [260, 0.012, 0],
};

type DotEyeKind = ProfessionalSpec["eyes"] | "x";

const PATTERNS: Readonly<
  Record<DotEyeKind, { w: number; d: readonly (readonly [number, number])[] }>
> = {
  pill: {
    w: 2,
    d: [
      [-0.5, -1],
      [0.5, -1],
      [-0.5, 0],
      [0.5, 0],
      [-0.5, 1],
      [0.5, 1],
    ],
  },
  dot: {
    w: 2,
    d: [
      [-0.5, -1],
      [0.5, -1],
      [-0.5, 0],
      [0.5, 0],
    ],
  },
  arc: {
    w: 3,
    d: [
      [-1, 0],
      [0, -1],
      [1, 0],
    ],
  },
  line: {
    w: 3,
    d: [
      [-1, 0],
      [0, 0],
      [1, 0],
    ],
  },
  square: {
    w: 3,
    d: [
      [-1, -1],
      [0, -1],
      [1, -1],
      [-1, 0],
      [0, 0],
      [1, 0],
      [-1, 1],
      [0, 1],
      [1, 1],
    ],
  },
  x: {
    w: 3,
    d: [
      [-1, -1],
      [1, -1],
      [0, 0],
      [-1, 1],
      [1, 1],
    ],
  },
};

interface Grid {
  cols: number;
  rows: number;
  pitch: number;
  cx: number;
  cy: number;
  even: number;
  odd: number;
  inside: (u: number, v: number) => boolean;
}

const GRIDS: Readonly<Record<"bot" | "orb", Grid>> = {
  bot: { cols: 9, rows: 5, pitch: 2.3, cx: 20, cy: 19.6, even: 2.5, odd: 3, inside: () => true },
  orb: {
    cols: 7,
    rows: 5,
    pitch: 2.25,
    cx: 20,
    cy: 20.4,
    even: 1.5,
    odd: 2,
    inside: (u, v) => u * u + v * v <= 1.15,
  },
};

/**
 * Eyes after a dot-matrix face: a grid of faint dots with the eyes lit on it. Looking and crossing
 * move lit dots on the grid rather than drawing new shapes. Small, the faint dots go and the lit
 * ones grow.
 */
export function DotEyes({
  where,
  kind,
  look,
  small,
  className,
  glow,
}: {
  where: "bot" | "orb";
  kind: DotEyeKind;
  look: readonly [number, number];
  small: boolean;
  className: string;
  glow: string;
}) {
  const g = GRIDS[where];
  const p = PATTERNS[kind];
  const cc = (g.cols - 1) / 2;
  const rc = (g.rows - 1) / 2;
  const off = p.w % 2 === 1 ? g.odd : g.even;
  const at = (col: number, row: number) =>
    [g.cx + (col - cc) * g.pitch, g.cy + (row - rc) * g.pitch] as const;
  const lit = new Set<string>();
  for (const c of [cc - off, cc + off])
    for (const [dx, dy] of p.d) lit.add(`${c + dx + look[0]},${rc + dy + look[1]}`);
  const ghosts: [number, number][] = [];
  if (!small)
    for (let col = 0; col < g.cols; col += 1)
      for (let row = 0; row < g.rows; row += 1)
        if (!lit.has(`${col},${row}`) && g.inside((col - cc) / (cc + 0.5), (row - rc) / (rc + 0.5)))
          ghosts.push([col, row]);
  const r = small ? 1.12 : 0.92;
  const dots = [...lit].map((key) => {
    const [col = 0, row = 0] = key.split(",").map(Number);
    const [x, y] = at(col, row);
    return <circle key={key} cx={x.toFixed(2)} cy={y.toFixed(2)} r={r} className={className} />;
  });
  return (
    <>
      <g>
        {ghosts.map(([col, row]) => {
          const [x, y] = at(col, row);
          return (
            <circle
              key={`${col},${row}`}
              cx={x.toFixed(2)}
              cy={y.toFixed(2)}
              r=".62"
              className={`${className} i-ghost`}
            />
          );
        })}
      </g>
      <g className="i-feat">
        <g className="i-deyes" style={{ "--pitch": `${g.pitch}px` }}>
          <g className="i-eyes">
            <g className="i-glow" filter={`url(#${glow})`}>
              {dots}
            </g>
            {dots}
          </g>
        </g>
      </g>
    </>
  );
}

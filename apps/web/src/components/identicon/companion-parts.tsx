import type { ReactElement } from "react";

import type { CompanionSpec } from "./spec";

export interface Face {
  x: number;
  y: number;
  /** Half the distance between the eyes. */
  sx: number;
  /** The mouth's height. */
  my: number;
  cheekX?: number;
  cheekY?: number;
}

export interface Kind {
  parts: ReactElement;
  face: Face;
  bottom: number;
  spec: readonly [number, number, number, number];
  crown: readonly [number, number];
}

const sw16 = { strokeWidth: 1.6, strokeLinejoin: "round" } as const;

export const KINDS: Readonly<Record<CompanionSpec["kind"], Kind>> = {
  robot: {
    parts: (
      <>
        <rect x="19.2" y="7" width="1.6" height="5" rx=".8" className="i-p" />
        <circle cx="20" cy="6.6" r="2.1" className="i-p" />
        <rect x="8.3" y="16.6" width="3.7" height="8.4" rx="1.85" className="i-p" />
        <rect x="28" y="16.6" width="3.7" height="8.4" rx="1.85" className="i-p" />
        <rect x="10.8" y="10.6" width="18.4" height="18" rx="5.6" className="i-p" />
      </>
    ),
    face: { x: 20, y: 19.6, sx: 4.2, my: 23.4 },
    bottom: 28.6,
    spec: [15.2, 13.6, 3.4, 1.4],
    crown: [20, 10.6],
  },
  frog: {
    parts: (
      <>
        <ellipse cx="15" cy="32" rx="3.4" ry="2" className="i-p" />
        <ellipse cx="25" cy="32" rx="3.4" ry="2" className="i-p" />
        <ellipse cx="20" cy="24" rx="10.6" ry="9" className="i-p" />
        <circle cx="14.6" cy="15.8" r="4.1" className="i-p" />
        <circle cx="25.4" cy="15.8" r="4.1" className="i-p" />
        <ellipse cx="12.3" cy="27.2" rx="2.5" ry="3" className="i-p" />
        <ellipse cx="27.7" cy="27.2" rx="2.5" ry="3" className="i-p" />
      </>
    ),
    face: { x: 20, y: 15.6, sx: 5.4, my: 21.6, cheekY: 23.6 },
    bottom: 34,
    spec: [14.2, 13.4, 2, 1],
    crown: [20, 9.4],
  },
  cat: {
    parts: (
      <>
        <path d="M10.8 18L11.7 8.9Q12 7.6 13.1 8.3L19 13.6Z" className="i-p i-ps" {...sw16} />
        <path d="M29.2 18L28.3 8.9Q28 7.6 26.9 8.3L21 13.6Z" className="i-p i-ps" {...sw16} />
        <path d="M13 14.4L13.4 10.6L16.4 13.2Z" className="i-lite" />
        <path d="M27 14.4L26.6 10.6L23.6 13.2Z" className="i-lite" />
        <rect x="9.8" y="11.8" width="20.4" height="17.6" rx="8.8" className="i-p" />
      </>
    ),
    face: { x: 20, y: 20.4, sx: 4.6, my: 24 },
    bottom: 29.4,
    spec: [14.6, 15, 3.4, 1.4],
    crown: [20, 11.8],
  },
  bear: {
    parts: (
      <>
        <circle cx="12.6" cy="13.4" r="3.9" className="i-p" />
        <circle cx="27.4" cy="13.4" r="3.9" className="i-p" />
        <circle cx="12.6" cy="13.4" r="1.9" className="i-lite" />
        <circle cx="27.4" cy="13.4" r="1.9" className="i-lite" />
        <circle cx="20" cy="21.6" r="10.2" className="i-p" />
        <ellipse cx="20" cy="25.4" rx="4.3" ry="3.2" className="i-lite" />
        <ellipse cx="20" cy="24.2" rx="1.35" ry=".95" className="i-ink" />
      </>
    ),
    face: { x: 20, y: 19.4, sx: 4.6, my: 26 },
    bottom: 31.8,
    spec: [15, 15.4, 3.2, 1.4],
    crown: [20, 11.4],
  },
  bunny: {
    parts: (
      <>
        <ellipse
          cx="15.6"
          cy="11.4"
          rx="2.8"
          ry="6.8"
          transform="rotate(-8 15.6 11.4)"
          className="i-p"
        />
        <ellipse
          cx="24.4"
          cy="11.4"
          rx="2.8"
          ry="6.8"
          transform="rotate(8 24.4 11.4)"
          className="i-p"
        />
        <ellipse
          cx="15.6"
          cy="11.8"
          rx="1.2"
          ry="4.6"
          transform="rotate(-8 15.6 11.8)"
          className="i-lite"
        />
        <ellipse
          cx="24.4"
          cy="11.8"
          rx="1.2"
          ry="4.6"
          transform="rotate(8 24.4 11.8)"
          className="i-lite"
        />
        <ellipse cx="20" cy="24.2" rx="9.9" ry="8.7" className="i-p" />
      </>
    ),
    face: { x: 20, y: 23.2, sx: 4.4, my: 26.8 },
    bottom: 32.9,
    spec: [15, 18.4, 3.2, 1.3],
    crown: [20, 15.5],
  },
  ghost: {
    parts: (
      <>
        <ellipse cx="9.6" cy="23.2" rx="1.9" ry="2.6" className="i-p" />
        <ellipse cx="30.4" cy="23.2" rx="1.9" ry="2.6" className="i-p" />
        <path
          d="M10 31.6V20.6A10 10 0 0 1 30 20.6V31.6Q28.33 29.4 26.67 31.6T23.33 31.6T20 31.6T16.67 31.6T13.33 31.6T10 31.6Z"
          className="i-p"
        />
      </>
    ),
    face: { x: 20, y: 19.8, sx: 4.2, my: 23.4 },
    bottom: 31.6,
    spec: [15, 14, 3.2, 1.4],
    crown: [20, 10.6],
  },
  drop: {
    parts: (
      <path
        d="M20 8.6C23.4 13 31 17.2 31 25C31 30.6 26.2 33.2 20 33.2S9 30.6 9 25C9 17.2 16.6 13 20 8.6Z"
        className="i-p"
      />
    ),
    face: { x: 20, y: 23, sx: 4.4, my: 26.6 },
    bottom: 33.2,
    spec: [15.2, 18, 2.6, 1.3],
    crown: [20, 9],
  },
  sprout: {
    parts: (
      <>
        <path
          d="M20 12.8V9.6"
          className="i-p i-ps"
          fill="none"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <path d="M20 9.8c-.8-3-4-4.6-7.1-3.8c.9 2.9 4.1 4.4 7.1 3.8Z" className="i-p" />
        <path d="M20 9.8c.9-3.2 3.9-4.9 6.7-4.1c-.7 2.9-3.8 4.6-6.7 4.1Z" className="i-p" />
        <circle cx="20" cy="22.8" r="10.4" className="i-p" />
      </>
    ),
    face: { x: 20, y: 21.6, sx: 4.6, my: 25.2 },
    bottom: 33.2,
    spec: [14.8, 16.2, 3.2, 1.4],
    crown: [20, 12.4],
  },
  mushroom: {
    parts: (
      <>
        <rect x="13.4" y="18.4" width="13.2" height="14.2" rx="5.6" className="i-cream" />
        <rect x="13.4" y="18.4" width="13.2" height="3.2" className="i-shade" opacity=".18" />
        <path
          d="M6.6 20.4C6.6 12.6 12.6 8.2 20 8.2S33.4 12.6 33.4 20.4C33.4 21.9 32.3 22.6 30.9 22.6H9.1C7.7 22.6 6.6 21.9 6.6 20.4Z"
          className="i-p"
        />
        <circle cx="13.8" cy="14" r="1.9" className="i-lite" />
        <circle cx="24.6" cy="11.8" r="1.5" className="i-lite" />
        <circle cx="28" cy="17.4" r="1.3" className="i-lite" />
      </>
    ),
    face: { x: 20, y: 26.2, sx: 3.3, my: 29.2, cheekX: 2.4 },
    bottom: 32.6,
    spec: [17.6, 10.8, 3.4, 1.2],
    crown: [20, 8.2],
  },
  cloud: {
    parts: (
      <>
        <circle cx="13.8" cy="22.6" r="6.4" className="i-p" />
        <circle cx="27" cy="23" r="6" className="i-p" />
        <circle cx="20.6" cy="18.6" r="8.2" className="i-p" />
        <rect x="9.6" y="22" width="21.8" height="8.8" rx="4.4" className="i-p" />
      </>
    ),
    face: { x: 20.4, y: 21.8, sx: 4.2, my: 25.4 },
    bottom: 30.8,
    spec: [17, 13.4, 3.2, 1.3],
    crown: [20.6, 10.4],
  },
  star: {
    parts: (
      <path
        d="M20.00 9.80L23.88 17.06L31.98 18.51L26.28 24.44L27.41 32.59L20.00 29.00L12.59 32.59L13.72 24.44L8.02 18.51L16.12 17.06Z"
        className="i-p i-ps"
        strokeWidth="3.4"
        strokeLinejoin="round"
        style={{ "--sw": "3.4px" }}
      />
    ),
    face: { x: 20, y: 22.6, sx: 3.3, my: 26.2 },
    bottom: 33,
    spec: [16.6, 18.2, 2.4, 1.1],
    crown: [20, 10.4],
  },
  flame: {
    parts: (
      <path
        d="M20 6.4C22.2 11 28.8 13.6 29.8 21.2C30.6 28 26 33.2 20 33.2S9.4 28 10.2 21.2C10.7 16.9 13.3 14.6 15 12.4C15.4 15.3 16.6 16.6 18.1 17C17.5 12.8 18.3 9.4 20 6.4Z"
        className="i-p"
      />
    ),
    face: { x: 20, y: 24.4, sx: 4, my: 28 },
    bottom: 33.2,
    spec: [14.6, 21, 2.4, 1.3],
    crown: [20, 8],
  },
  planet: {
    parts: (
      <>
        <ellipse
          cx="20"
          cy="21"
          rx="13.6"
          ry="4"
          transform="rotate(-14 20 21)"
          className="i-ring"
          fill="none"
          strokeWidth="2.2"
        />
        <circle cx="20" cy="20.6" r="9.2" className="i-p" />
        <path
          d="M6.4 21A13.6 4 0 0 0 33.6 21"
          transform="rotate(-14 20 21)"
          className="i-ring"
          fill="none"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
      </>
    ),
    face: { x: 20, y: 18.2, sx: 3.8, my: 21.8 },
    bottom: 31,
    spec: [15.6, 14.8, 2.8, 1.3],
    crown: [20, 11],
  },
};

type EyeKind = CompanionSpec["eyes"] | "x";

function eye(kind: Exclude<EyeKind, "wink">, x: number, y: number): ReactElement {
  switch (kind) {
    case "bead":
      return (
        <>
          <ellipse cx={x} cy={y} rx="1.85" ry="2.15" className="i-ink" />
          <circle cx={x + 0.6} cy={y - 0.75} r=".65" className="i-glint" />
        </>
      );
    case "big":
      return (
        <>
          <circle cx={x} cy={y} r="2.6" className="i-ink" />
          <circle cx={x + 0.85} cy={y - 0.9} r=".9" className="i-glint" />
          <circle cx={x - 0.7} cy={y + 0.8} r=".35" className="i-glint" />
        </>
      );
    case "happy":
      return (
        <path
          d={`M${x - 1.7} ${y + 0.7}q1.8 -2.4 3.6 0`}
          className="i-inks"
          strokeWidth="1.35"
          strokeLinecap="round"
          fill="none"
        />
      );
    case "sleepy":
      return <path d={`M${x - 2} ${y - 0.4}h4a2 1.7 0 0 1 -4 0Z`} className="i-ink" />;
    case "x":
      return (
        <path
          d={`M${x - 1.3} ${y - 1.3}l2.6 2.6M${x + 1.3} ${y - 1.3}l-2.6 2.6`}
          className="i-inks"
          strokeWidth="1.1"
          strokeLinecap="round"
        />
      );
  }
}

export function Eyes({ kind, face: f }: { kind: EyeKind; face: Face }) {
  if (kind === "wink")
    return (
      <>
        {eye("bead", f.x - f.sx, f.y)}
        {eye("happy", f.x + f.sx, f.y)}
      </>
    );
  return (
    <>
      {eye(kind, f.x - f.sx, f.y)}
      {eye(kind, f.x + f.sx, f.y)}
    </>
  );
}

export function Mouth({ kind, face: f }: { kind: CompanionSpec["mouth"] | "sad"; face: Face }) {
  switch (kind) {
    case "smile":
      return (
        <path
          d={`M${f.x - 1.6} ${f.my - 0.4}q1.6 1.7 3.2 0`}
          className="i-inks"
          strokeWidth="1.2"
          strokeLinecap="round"
          fill="none"
        />
      );
    case "open":
      return (
        <>
          <path d={`M${f.x - 1.9} ${f.my - 0.6}h3.8a1.9 2 0 0 1 -3.8 0Z`} className="i-ink" />
          <ellipse cx={f.x} cy={f.my + 0.85} rx=".9" ry=".5" className="i-tongue" />
        </>
      );
    case "o":
      return <ellipse cx={f.x} cy={f.my} rx=".85" ry="1.05" className="i-ink" />;
    case "cat":
      return (
        <path
          d={`M${f.x - 2} ${f.my - 0.4}q1 1.2 2 0q1 1.2 2 0`}
          className="i-inks"
          strokeWidth="1"
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
      );
    case "sad":
      return (
        <path
          d={`M${f.x - 1.4} ${f.my + 0.4}q1.4 -1.2 2.8 0`}
          className="i-inks"
          strokeWidth="1"
          strokeLinecap="round"
          fill="none"
        />
      );
    case "none":
      return null;
  }
}

export function Cheeks({
  kind,
  face: f,
  blur,
}: {
  kind: CompanionSpec["cheeks"];
  face: Face;
  blur: string;
}) {
  if (kind === "none") return null;
  return (
    <>
      {[-1, 1].map((side) => (
        <ellipse
          key={side}
          cx={f.x + side * (f.sx + (f.cheekX ?? 2))}
          cy={f.cheekY ?? f.y + 2.3}
          rx="1.6"
          ry="1"
          className="i-blush"
          filter={`url(#${blur})`}
        />
      ))}
    </>
  );
}

const PETALS = [0, 72, 144, 216, 288];

export function Extra({ kind, of }: { kind: CompanionSpec["extra"]; of: Kind }) {
  const [x, y] = of.crown;
  switch (kind) {
    case "none":
      return null;
    case "bow":
      return (
        <g transform={`translate(${x + 5.6} ${y + 0.8}) rotate(18)`}>
          <path
            d="M0 0L-3.6 -2.4Q-4.4 0 -3.6 2.4Z M0 0L3.6 -2.4Q4.4 0 3.6 2.4Z"
            className="i-acc"
          />
          <circle r="1.1" className="i-accd" />
        </g>
      );
    case "flower":
      return (
        <g transform={`translate(${x - 5.4} ${y + 0.6})`}>
          {PETALS.map((a) => (
            <ellipse
              key={a}
              cx="0"
              cy="-1.5"
              rx="1.1"
              ry="1.5"
              transform={`rotate(${a})`}
              className="i-acc"
            />
          ))}
          <circle r=".9" className="i-sun" />
        </g>
      );
    case "sparkle":
      return (
        <>
          <path
            d="M32 6.4q.5 2.4 2.6 2.9q-2.1.5-2.6 2.9q-.5-2.4-2.6-2.9q2.1-.5 2.6-2.9Z"
            className="i-sun"
          />
          <circle cx="8.4" cy="10" r=".8" className="i-sun" />
        </>
      );
  }
}

/** A hue's angle, and how far a warm green is lifted so it does not go muddy when deep. */
export const HUES: Readonly<Record<CompanionSpec["hue"], readonly [number, number]>> = {
  red: [22, 0],
  orange: [55, 0.02],
  yellow: [92, 0.06],
  lime: [128, 0.04],
  mint: [165, 0],
  teal: [200, 0],
  sky: [232, 0],
  blue: [262, 0],
  purple: [298, 0],
  pink: [345, 0],
};

import type { Spelled } from "./shared-servers-model";

/** `pieces` as text, each marked character a chip a screen reader names. */
export function SpelledText({ pieces }: { pieces: Spelled }) {
  return pieces.map((piece, i) =>
    "text" in piece ? (
      <span key={`${i}t`}>{piece.text}</span>
    ) : (
      <mark
        key={`${i}m`}
        aria-label={`character ${piece.mark}`}
        className="mx-px rounded-sm border border-status-needs/60 bg-transparent px-0.5 font-sans text-status-needs"
      >
        {piece.mark}
      </mark>
    ),
  );
}

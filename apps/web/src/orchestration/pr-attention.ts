import type { PrGlyphKind } from "@/components/pr-glyph-model";

import type { PrChip } from "./overview-pr-chips-model";

const ATTENTION: Readonly<Record<PrGlyphKind, number>> = {
  failing: 1,
  changes: 1,
  conflicts: 1,
  pending: 2,
  open: 3,
  draft: 3,
  unknown: 3,
  ready: 4,
  merged: 5,
  closed: 5,
};

const attentionOf = (chip: PrChip) =>
  chip.tone === "danger" ? 0 : chip.tone === "warning" ? 1 : ATTENTION[chip.kind];

/**
 * A row's chips with the one that most needs someone first: what blocks the merge, then what
 * someone has to look at, then checks still running, then the rest, green and merged last. Ties
 * keep their order, the worker's own PR first.
 */
export const byAttention = (chips: readonly PrChip[]): readonly PrChip[] =>
  chips
    .map((chip, index) => ({ chip, index, rank: attentionOf(chip) }))
    .toSorted((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ chip }) => chip);

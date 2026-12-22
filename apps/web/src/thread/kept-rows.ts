const NONE: ReadonlySet<string> = new Set();

export interface KeptRows {
  /** The replies streaming, and the turn running, as of the last look. */
  readonly live: ReadonlySet<string>;
  readonly running: string | undefined;
  /** The replies that ended since the reader scrolled up, whose calls stay ungrouped. */
  readonly replies: ReadonlySet<string>;
  /** The turn that ended since then, which stays unfolded. */
  readonly turn: string | undefined;
}

export const NOTHING_KEPT: KeptRows = {
  live: NONE,
  running: undefined,
  replies: NONE,
  turn: undefined,
};

/**
 * What stays as it was shown though it is over. A turn that ends folds, and its calls join into
 * groups: under a reader who has scrolled up into it, that would take away what they are reading.
 * So for as long as they are `away` from the end it all stays, and folds once they are back there.
 */
export function keepRows(
  was: KeptRows,
  now: Pick<KeptRows, "live" | "running"> & { readonly away: boolean },
): KeptRows {
  const { live, running } = now;
  const ended = now.away ? [...was.live].filter((id) => !live.has(id)) : [];
  const replies = !now.away
    ? NONE
    : ended.length === 0
      ? was.replies
      : new Set([...was.replies, ...ended]);
  const over = was.running !== undefined && was.running !== running ? was.running : was.turn;
  const turn = now.away ? over : undefined;
  return was.live === live &&
    was.running === running &&
    was.replies === replies &&
    was.turn === turn
    ? was
    : { live, running, replies, turn };
}

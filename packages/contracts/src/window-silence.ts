/** The query a window's socket is dialled with after it dropped the last one for hearing nothing. */
export const AFTER_SILENCE = "after_silence";

/** What a window says of a socket it dropped for hearing nothing, in the dials after it. */
export interface WindowSilence {
  /** Since the browser last gave the page a frame. */
  readonly deliveredMs: number;
  /** Since the page last counted one. */
  readonly countedMs: number;
  /** What the page had said that never left the browser. */
  readonly unsentBytes: number;
  readonly openMs: number;
}

const MOST = 999_999_999;

export const silenceText = (silence: WindowSilence): string =>
  [silence.deliveredMs, silence.countedMs, silence.unsentBytes, silence.openMs]
    .map((each) => Math.min(MOST, Math.max(0, Math.round(each))))
    .join("-");

/** Reads `silenceText`: four numbers, or undefined for anything else. */
export const silenceFrom = (text: string | null): WindowSilence | undefined => {
  const [, deliveredMs, countedMs, unsentBytes, openMs] =
    /^(\d{1,9})-(\d{1,9})-(\d{1,9})-(\d{1,9})$/.exec(text ?? "") ?? [];
  return openMs === undefined
    ? undefined
    : {
        deliveredMs: Number(deliveredMs),
        countedMs: Number(countedMs),
        unsentBytes: Number(unsentBytes),
        openMs: Number(openMs),
      };
};

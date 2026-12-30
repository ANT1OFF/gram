import type { UsageSummary } from "@gram/contracts";
import { contextPct } from "./ledger.ts";

/** How full an orchestrator's context is, in percent, when its digest says so at the latest. */
export const CONTEXT_NOTE_PCT = 90;

/** The room to write memory in that the note leaves before the agent compacts, in tokens. */
export const CONTEXT_NOTE_ROOM = 40_000;

/** The most of what the agent can hold before it compacts that `CONTEXT_NOTE_ROOM` may take. */
export const CONTEXT_NOTE_ROOM_SHARE = 0.2;

const noteDue = (usage: UsageSummary, pct: number): boolean => {
  if (pct >= CONTEXT_NOTE_PCT) return true;
  const { compactsAt, contextTokens } = usage;
  if (compactsAt === undefined || contextTokens === undefined) return false;
  const room = Math.min(CONTEXT_NOTE_ROOM, compactsAt * CONTEXT_NOTE_ROOM_SHARE);
  return contextTokens >= compactsAt - room;
};

/**
 * The digest's context note, once per crossing, and whether it has been given for this crossing.
 * It is due `CONTEXT_NOTE_ROOM` before the agent compacts where that point is known, and at
 * `CONTEXT_NOTE_PCT` at the latest. `noted` is what was known before; a reading below that (a
 * compaction, a fresh session) clears it, and no reading leaves it as it was. The agent compacts by
 * itself, so the note asks only that memory be up to date.
 */
export const contextNote = (
  usage: UsageSummary | undefined,
  noted: boolean,
): { readonly note: string | undefined; readonly noted: boolean } => {
  const pct = contextPct(usage);
  if (usage === undefined || pct === undefined) return { note: undefined, noted };
  if (!noteDue(usage, pct)) return { note: undefined, noted: false };
  if (noted) return { note: undefined, noted };
  return {
    note: `Your context is ${pct} % full; write anything unsaved to memory.`,
    noted: true,
  };
};

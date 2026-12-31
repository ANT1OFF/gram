import type { UsageSummary } from "@gram/contracts";

/**
 * What a turn's reply keeps of its usage: the tokens the turn used and the context it left, which
 * the reply's token line reads. Not the dollars, which are the whole thread's so far, nor when its
 * cache was last written, which only the idle compaction reads from the thread.
 */
export const replyUsage = (usage: UsageSummary | undefined): UsageSummary | undefined => {
  if (usage === undefined) return undefined;
  const { costUsd: _cost, costEstimated: _estimated, lastRequestAt: _lastRequest, ...kept } = usage;
  return kept;
};

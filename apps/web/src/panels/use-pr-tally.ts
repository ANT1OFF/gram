import type { ThreadId } from "@gram/contracts";

import { useThreadsStore } from "@/stores/threads";

import { prCountOf, showsRepoSections } from "./pr-repos-model";

/**
 * How many PRs the PR tab lists in its sections, for its name ("PRs 2"); 0 while it shows one PR
 * as it always has.
 */
export const usePrTally = (threadId: ThreadId | undefined): number =>
  useThreadsStore((s) => {
    const entry = threadId === undefined ? undefined : s.byId[threadId];
    if (entry === undefined || !showsRepoSections(entry.thread, entry.git)) return 0;
    return prCountOf(entry.thread, entry.git);
  });

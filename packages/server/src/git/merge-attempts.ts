import type { Thread, ThreadId } from "@gram/contracts";
import type { PrRef } from "./extra-prs.ts";
import { armedOf } from "./merge-check-cancel.ts";

/** The key a merge attempt of `pr` on `threadId` runs under: one per PR, not per thread. */
export const prKey = (threadId: ThreadId, pr: PrRef) =>
  `${threadId}\u0000${pr.repo.toLowerCase()}#${pr.number}`;

/** The keys of `thread`'s PRs with a merge armed. */
export const armedKeys = (thread: Thread) =>
  new Set(armedOf(thread).map((bound) => prKey(thread.id, bound)));

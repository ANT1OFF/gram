import type { Thread } from "@gram/contracts";

import { lazyPart } from "@/lib/lazy-part";

const body = lazyPart(() => import("./stuck-card-body"));

/**
 * "Why is it stuck?", under the header of a worker that hasn't moved for `STUCK_AFTER_MS`: how long
 * it has sat, the helper's one sentence on its last events and PRs (or, with helpers off, those
 * facts themselves), a few nudges, and "Snooze 1 day". A nudge only fills a composer; nothing is
 * sent until you send it, and the helper never sends anything.
 */
export function StuckCard({ thread }: { thread: Thread }) {
  const worker = thread.spawnedBy !== undefined;
  const mod = body.useModule(worker);
  if (!worker || mod === undefined) return null;
  return <mod.StuckCardBody thread={thread} />;
}

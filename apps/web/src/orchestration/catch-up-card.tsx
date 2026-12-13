import type { Thread } from "@gram/contracts";

import { lazyPart } from "@/lib/lazy-part";

const body = lazyPart(() => import("./catch-up-card-body"));

/**
 * "Catch me up", at the top of a worker you open after a report you hadn't seen: the helper's one
 * or two sentences on what changed since you last looked. Only when they add to that report, which
 * the view shows already (in the transcript, or a finished worker's Last report): the same words
 * twice, one above the other, said nothing. Decided once, as the view opens: a report that lands
 * while you watch is one you saw. Reading it changes nothing about the worker. It sits above the
 * transcript, never over it; the transcript fades under it as it does into the composer.
 */
export function CatchUpCard({ thread }: { thread: Thread }) {
  const worker = thread.spawnedBy !== undefined;
  const mod = body.useModule(worker);
  if (!worker || mod === undefined) return null;
  return <mod.CatchUpCardBody thread={thread} />;
}

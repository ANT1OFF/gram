import type { FeatureCard } from "@gram/contracts";

/** A feature card as the endpoint hears of it. */
export const featureCardEvent = (card: FeatureCard) => ({
  type: "featureCard.upsert" as const,
  workspaceId: card.workspaceId,
  data: {
    id: `${card.workspaceId}/${card.feature}`,
    title: card.feature,
    status: card.station,
    version: card.version,
    ...(card.paused === true ? { paused: true } : {}),
    ...(card.workers.some(({ prs }) => prs.some((pr) => pr.state === "open"))
      ? { openPr: true }
      : {}),
    workers: card.workers.map((worker) => worker.threadId),
    pulls: Object.fromEntries(
      card.workers.flatMap(({ threadId, prs }) => (prs.length === 0 ? [] : [[threadId, prs]])),
    ),
  },
});

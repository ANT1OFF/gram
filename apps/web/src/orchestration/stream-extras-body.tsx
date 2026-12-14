import type { GramUIMessage, ThreadId } from "@gram/contracts";
import type { ReactNode } from "react";

import { endWordOf, FeatureCardView } from "./feature-card";
import type { OrchestratorStream } from "./stream-context";
import { cardRows, quietCard } from "./stream-model";
import { UpdateBlock, UpdateRun } from "./update-block";

export function StreamExtrasBody({
  stream,
  extras,
  renderReply,
}: {
  stream: OrchestratorStream;
  extras: NonNullable<ReturnType<OrchestratorStream["plan"]["extras"]["get"]>>;
  renderReply?: ((reply: GramUIMessage) => ReactNode) | undefined;
}) {
  const titleOf = (threadId: ThreadId) =>
    stream.workers.find((worker) => worker.threadId === threadId)?.title;
  const endWord = (feature: string) => {
    const card = stream.cards.get(feature);
    return card === undefined ? "merged" : endWordOf(card);
  };
  const cardOf = (feature: string) => {
    const card = stream.cards.get(feature);
    return card === undefined ? null : (
      <FeatureCardView key={feature} card={card} workerTitle={titleOf} />
    );
  };
  return (
    <div data-testid="stream-extras" className="mt-3 flex flex-col gap-3 first:mt-0">
      {extras.run === undefined ? (
        <UpdateBlock
          lines={extras.lines}
          digests={extras.digests}
          replies={extras.replies}
          renderReply={renderReply}
        />
      ) : (
        <UpdateRun
          parts={extras.run}
          renderMerged={cardOf}
          renderReply={renderReply}
          endWord={endWord}
        />
      )}
      {cardRows(extras.cards, (feature) => {
        const card = stream.cards.get(feature);
        return stream.quiet === true && card !== undefined && quietCard(card);
      }).map((row) =>
        row.kind === "card" ? (
          cardOf(row.feature)
        ) : (
          <UpdateRun
            key={`run:${row.parts.map((part) => (part.kind === "merged" ? part.feature : "")).join(" ")}`}
            parts={row.parts}
            renderMerged={cardOf}
            endWord={endWord}
          />
        ),
      )}
    </div>
  );
}

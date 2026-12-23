import type { ThreadId } from "@gram/contracts";

import { FeatureCardView } from "./feature-card";
import type { OrchestratorStream } from "./stream-context";
import { UpdateBlock } from "./update-block";

export function StreamExtrasBody({
  stream,
  extras,
}: {
  stream: OrchestratorStream;
  extras: NonNullable<ReturnType<OrchestratorStream["plan"]["extras"]["get"]>>;
}) {
  const titleOf = (threadId: ThreadId) =>
    stream.workers.find((worker) => worker.threadId === threadId)?.title;
  return (
    <div data-testid="stream-extras" className="mt-3 flex flex-col gap-3 first:mt-0">
      <UpdateBlock lines={extras.lines} digests={extras.digests} />
      {extras.cards.map((feature) => {
        const card = stream.cards.get(feature);
        return (
          card !== undefined && <FeatureCardView key={feature} card={card} workerTitle={titleOf} />
        );
      })}
    </div>
  );
}

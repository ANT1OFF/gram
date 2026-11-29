import type { ThreadId } from "@gram/contracts";
import { useQueryClient } from "@tanstack/react-query";

import { useApi } from "@/api/context";
import { Button } from "@/components/ui/button";

import { Notice, useReviewAction } from "./review/review-thread-card";

/** Reruns the failed jobs of the PR's checks, and says what it reran. */
export function RerunFailedChecks({
  threadId,
  available,
}: {
  threadId: ThreadId;
  available: boolean;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const action = useReviewAction();
  if (!available && !action.notice) return null;
  return (
    <div className="flex flex-col gap-1 px-3 pb-1">
      {available && (
        <Button
          size="xs"
          variant="outline"
          className="w-fit"
          disabled={action.pending}
          onClick={() =>
            void action.run(async () => {
              try {
                const { runIds, skipped } = await api.prRerunChecks(threadId);
                const runs = runIds.length === 1 ? "1 run" : `${runIds.length} runs`;
                const others =
                  skipped.length === 0 ? "" : ` Rerun ${skipped.join(", ")} on its provider.`;
                return `Rerunning the failed jobs of ${runs}.${others}`;
              } finally {
                await queryClient.invalidateQueries({ queryKey: ["git.prDetail", threadId] });
              }
            })
          }
        >
          Rerun failed
        </Button>
      )}
      <Notice notice={action.notice} />
    </div>
  );
}

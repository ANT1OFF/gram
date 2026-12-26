import type { QuestionDelivery, WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { StoredWorkerQuestion } from "../outbox.ts";
import type { OrchestrationKit } from "./kit.ts";

/** Tells a worker how its question was closed. The answer carries its orchestrator's words on. */
export const deliverToWorker = (
  { findWorkspace, runtimes }: Pick<OrchestrationKit, "findWorkspace" | "runtimes">,
  workspaceId: WorkspaceId,
  question: StoredWorkerQuestion,
  text: string,
) =>
  findWorkspace(workspaceId).pipe(
    Effect.flatMap((state) => {
      const holder = state?.workspace.orchestratorThreadId;
      return runtimes.sendNotice(question.threadId, `question:${question.id}`, {
        text,
        ...(holder === undefined ? {} : { wordsFrom: [holder] }),
      });
    }),
    Effect.map((sent): QuestionDelivery =>
      sent.steered ? "steered" : sent.queued ? "queued" : "sent",
    ),
  );

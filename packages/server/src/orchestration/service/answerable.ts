import type { PendingRequest, QuestionRequest } from "@gram/contracts";

import { refusal } from "../rules.ts";

/**
 * Whether an orchestrator may answer a worker's waiting `request` for the user (`answer_worker`):
 * the question itself, or the refusal that says why not. Approvals and plan requests are the user's
 * at every level of autonomy, and so is a form the agent asked the user to fill in (`personOnly`).
 */
export const answerableForUser = (
  request: PendingRequest,
): { readonly question: QuestionRequest } | { readonly refused: string } => {
  if (request.kind !== "question")
    return {
      refused: refusal(
        "wrong_kind",
        `That request is ${request.kind === "approval" ? "an approval" : "a plan"}, and approval and plan requests are the user's at every level of autonomy. Only a question can be answered for them.`,
      ),
    };
  if (request.personOnly === true)
    return {
      refused: refusal(
        "person_only",
        "That question is a form the agent asked the user to fill in, and only the user answers it. Leave it to them.",
      ),
    };
  return { question: request };
};

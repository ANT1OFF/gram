import type { PendingRequest } from "@gram/contracts";

import { approvalTitle, PLAN_TITLE, QUESTION_TITLE } from "./request-title";

const arrivalWords = (request: PendingRequest): string => {
  if (request.kind === "approval") return `Waiting for your approval. ${approvalTitle(request)}`;
  if (request.kind === "plan") return `Waiting for you. ${PLAN_TITLE}`;
  const asked = request.questions.map(({ question }) => question).join(" ");
  return `Waiting for you. ${QUESTION_TITLE}: ${asked}`;
};

/**
 * Says the newest request to a screen reader when it arrives, wherever the focus is. It is drawn
 * before there is anything to say, since a live region that arrives with its words may stay silent.
 */
export function RequestArrival({ requests }: { requests: readonly PendingRequest[] }) {
  const newest = requests.at(-1);
  return (
    <p aria-live="polite" className="sr-only" data-testid="request-arrival">
      {newest !== undefined && <span key={newest.id}>{arrivalWords(newest)}</span>}
    </p>
  );
}

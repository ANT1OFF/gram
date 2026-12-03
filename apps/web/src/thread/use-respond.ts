import type { PendingRequest, RequestAnswer, ThreadId } from "@gram/contracts";
import { useState } from "react";

import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { respondToCard } from "@/api/respond-to-card";

import { useApprovalReceipts } from "./approval-receipt";
import type { ApprovalReceipt } from "./request-model";

/**
 * A card's answer, sent once at a time: named for the card as it was shown (`respondToCard`), and
 * with a receipt shown once it went. A failed one lets the card be answered again, and says why in
 * `refused` until the next try.
 */
export function useRespond(threadId: ThreadId, request: PendingRequest) {
  const api = useApi();
  const [pending, setPending] = useState(false);
  const [refused, setRefused] = useState<string | undefined>();
  const respond = async (answer: RequestAnswer, receipt?: ApprovalReceipt) => {
    if (pending) return;
    setPending(true);
    setRefused(undefined);
    try {
      await respondToCard(api, threadId, request, answer);
      if (receipt !== undefined)
        useApprovalReceipts.getState().show(threadId, receipt, {
          requestId: request.id,
          toolUseId: request.kind === "approval" ? request.toolUseId : undefined,
        });
    } catch (error) {
      console.error("respond", error);
      setRefused(errorMessage(error));
      setPending(false);
    }
  };
  return { respond, pending, refused };
}

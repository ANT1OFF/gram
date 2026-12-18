import {
  prFactsOf,
  requiredChecksOf,
  type MergeIntent,
  type MergeWaiting,
  type PrStatus,
  type WorkerPr,
} from "@gram/contracts";
import { redactText } from "../logging/redact.ts";

const checksText = (badge: PrStatus): string => {
  const required = requiredChecksOf(badge);
  return required === badge.checks ? required : `${required} (not required: ${badge.checks})`;
};

const botOnHead = (review: PrStatus["review"]): WorkerPr["botOnHead"] =>
  review?.roundInFlight === true
    ? "reviewing"
    : review?.reviewedHead === true || review?.verdictOnHead !== undefined
      ? "reviewed"
      : undefined;

/** One PR as a ledger row, with the merge intent its binding carries. */
export const prRow = (
  repo: string,
  badge: PrStatus,
  intent?: MergeIntent | undefined,
  monitored = false,
  waiting?: MergeWaiting | undefined,
): WorkerPr => {
  const verdict = badge.review?.verdictOnHead;
  const bot = botOnHead(badge.review);
  const changesBy = (badge.review?.humanReviews ?? [])
    .filter((review) => review.verdict === "changesRequested")
    .map((review) => review.author);
  return {
    repo,
    number: badge.number,
    state: prFactsOf(badge).state,
    checks: checksText(badge),
    ...(monitored ? { monitored: true as const } : {}),
    ...(verdict === undefined ? {} : { verdictOnHead: verdict }),
    ...(badge.mergeState === undefined ? {} : { mergeState: badge.mergeState }),
    url: badge.url,
    ...(badge.reviewDecision === undefined ? {} : { reviewDecision: badge.reviewDecision }),
    ...(badge.reviewRequests === undefined || badge.reviewRequests.length === 0
      ? {}
      : { reviewRequests: badge.reviewRequests }),
    ...(changesBy.length === 0 ? {} : { changesRequestedBy: changesBy }),
    ...(bot === undefined ? {} : { botOnHead: bot }),
    ...(badge.reviewUnread === true ? { reviewUnread: true as const } : {}),
    ...intentFields(intent, waiting, badge.headRefOid),
  };
};

/** A row's `mergeWhenReady`, from the binding's intent and wait; `head` is the badge's, if known. */
export const intentFields = (
  intent: MergeIntent | undefined,
  waiting: MergeWaiting | undefined,
  head?: string | undefined,
): Pick<WorkerPr, "mergeWhenReady"> =>
  intent === undefined && waiting === undefined
    ? {}
    : {
        mergeWhenReady: {
          ...(intent?.hold === undefined ? {} : { hold: redactText(intent.hold) }),
          ...(intent?.holdWaitsOn === undefined ? {} : { holdWaitsOn: intent.holdWaitsOn }),
          ...(intent?.heldBy === undefined ? {} : { heldBy: intent.heldBy }),
          ...(intent?.after?.length ? { after: intent.after } : {}),
          ...(intent?.failedOn !== undefined && intent.failedOn === head
            ? { refused: true as const }
            : {}),
          ...(waiting === undefined ? {} : { waiting: redactText(waiting.why) }),
        },
      };

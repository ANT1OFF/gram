import {
  localCheckOnHead,
  mergePolicyReady,
  type LocalCheckPass,
  type MergeIntent,
  type PrStatus,
  type ReviewBot,
} from "@gram/contracts";

/** The end of a refusal that only the user's new approval lifts. */
export const ASK_AGAIN =
  "call merge_when_ready again, so the user approves what it would merge now";

/**
 * Why the user's approval of `intent` no longer covers the PR `badge` shows, or `undefined`. A user
 * approval covers the base its card named, and on a fork the exact head too: anyone who can push
 * to a fork can move its head, so a new head there merges or runs nothing until the user approves
 * it. A head in the repository itself moves only by those the repository lets push. An approval
 * recorded before Gram recorded what it covers asks again. `autonomy` intents recheck ownership at
 * launch instead.
 */
export const approvalBlocker = (intent: MergeIntent, badge: PrStatus): string | undefined => {
  if (intent.allowedBy !== "user") return undefined;
  const approved = intent.approved;
  if (approved === undefined)
    return `the user's approval doesn't say which head and base it covers; ${ASK_AGAIN}`;
  if (badge.baseRef === undefined) return "its base branch isn't known yet";
  if (badge.baseRef !== approved.baseRef)
    return `its base changed from ${approved.baseRef} to ${badge.baseRef} after the user approved it; ${ASK_AGAIN}`;
  if (approved.fork && badge.headRefOid !== approved.head)
    return `its head is on a fork${approved.headRepo === undefined ? "" : ` (${approved.headRepo})`} and moved from ${approved.head.slice(0, 7)}, the head the user approved, to ${badge.headRefOid?.slice(0, 7) ?? "an unknown commit"}; Gram neither checks nor merges a new fork head until the user approves it: ${ASK_AGAIN}`;
  return undefined;
};

/**
 * Why the PR `badge` shows isn't to be merged now, before `after` is asked about, or `undefined`
 * when it is ready. A badge that didn't read the reviews can't say the approval is on its head.
 */
export const mergeBlocker = (
  intent: MergeIntent,
  badge: PrStatus,
  policy: "solo" | "bot" = "bot",
  bots?: ReadonlyArray<ReviewBot>,
  localCheck?: LocalCheckPass,
  declaredCi?: boolean,
): string | undefined => {
  if (intent.hold !== undefined) return `held: ${intent.hold}`;
  if (badge.state !== "OPEN") return `it is ${badge.state.toLowerCase()}`;
  if (badge.headRefOid === undefined) return "its head isn't known yet";
  if (intent.failedOn === badge.headRefOid) return "a merge of this head was refused";
  const drift = approvalBlocker(intent, badge);
  if (drift !== undefined) return drift;
  if (badge.reviewUnread === true) return "its reviews weren't read";
  if (!mergePolicyReady(badge, policy, bots, localCheck, declaredCi))
    return policy === "bot"
      ? "not approved on its head, green and clean yet"
      : declaredCi === true
        ? badge.mergeCiDeclared === true &&
          badge.mergeChecks !== undefined &&
          badge.mergeChecks !== "passing"
          ? `the CI its base declares (.gram/merge-ci.json) reads ${badge.mergeChecks} on its head`
          : "not fresh, its base's declared CI not passing on its head, or not allowed by GitHub yet"
        : localCheckOnHead(badge, localCheck)
          ? badge.mergeChecks === "pending"
            ? "locally checked, waiting on the CI jobs its merge policy always requires"
            : "locally checked, but not fresh, free of failing checks and allowed by GitHub yet"
          : "not fresh, green (or locally checked on its head) and allowed by GitHub yet";
  return undefined;
};

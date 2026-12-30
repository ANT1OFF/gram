import {
  type LimitWait,
  type ThreadId,
  isAntigravityGeminiModel,
  limitExpiresAt,
  limitPoolKey,
  limitStopsAccount,
  rosterName,
  type LimitRecord,
  type ModelRef,
  type RosterModel,
} from "@gram/contracts";
import {
  activeHolds,
  agentStopped,
  subscriptionLimits,
  usedPct,
  type RouteAlternative,
} from "../limit-pause.ts";
import {
  NOTE_KEYS_KEPT,
  withoutPermissionWait,
  withNotes,
  type LimitHold,
  type OutboxState,
  type StoredHeldBrief,
} from "../outbox.ts";
import { admittedForRole } from "../rules.ts";

/**
 * The outbox without the held brief `id`, and that brief: a cancel, or a release that ended (it
 * spawned, or failed for good).
 */
export const withoutHeld = (
  outbox: OutboxState,
  id: string,
): readonly [OutboxState, StoredHeldBrief | undefined] => {
  const held = outbox.heldBriefs ?? [];
  const found = held.find((brief) => brief.id === id);
  if (found === undefined) return [outbox, undefined];
  const kept = held.filter((brief) => brief.id !== id);
  const { heldBriefs: _, ...rest } = outbox;
  return [kept.length === 0 ? rest : { ...rest, heldBriefs: kept }, found];
};

/** The request id a held brief spawns under when its orchestrator gave none. */
export const heldRequestId = (brief: Pick<StoredHeldBrief, "id">) => `held:${brief.id}`;

/**
 * A release's claim on the held brief `id` (models/held-briefs): the brief stays in the outbox
 * until its release ends, so a server that stops mid-spawn releases it again on its next start,
 * and it carries a request id, so that release finishes the worker it half made rather than make a
 * second one.
 */
export const claimedHeld = (
  outbox: OutboxState,
  id: string,
): readonly [OutboxState, StoredHeldBrief | undefined] => {
  const found = outbox.heldBriefs?.find((brief) => brief.id === id);
  if (found === undefined) return [outbox, undefined];
  if (found.input.clientRequestId !== undefined) return [outbox, found];
  const keyed = { ...found, input: { ...found.input, clientRequestId: heldRequestId(found) } };
  return [
    { ...outbox, heldBriefs: outbox.heldBriefs!.map((brief) => (brief.id === id ? keyed : brief)) },
    keyed,
  ];
};

/** The outbox with `brief` held again: in place of its claimed self, or added when it is gone. */
export const heldAgain = (outbox: OutboxState, stored: StoredHeldBrief): OutboxState => {
  const brief = withoutPermissionWait(stored);
  const held = outbox.heldBriefs ?? [];
  return {
    ...outbox,
    heldBriefs: held.some((each) => each.id === brief.id)
      ? held.map((each) => (each.id === brief.id ? brief : each))
      : [...held, brief],
  };
};

/** Optional pool/scope fields copied from a model-scoped `LimitRecord` onto holds and held briefs. */
export const limitScopeFields = (
  limit: Pick<LimitRecord, "quota" | "scope">,
): Pick<LimitHold, "quota" | "scope"> =>
  limitStopsAccount(limit)
    ? {}
    : {
        ...(limit.quota === undefined ? {} : { quota: limit.quota }),
        ...(limit.scope === undefined ? {} : { scope: limit.scope }),
      };

/** Whether two holds or readings refer to the same agent, window, and canonical pool. */
export const sameLimitKey = (
  a: Pick<LimitHold, "agent" | "window" | "quota" | "scope">,
  b: Pick<LimitHold, "agent" | "window" | "quota" | "scope">,
): boolean => a.agent === b.agent && a.window === b.window && limitPoolKey(a) === limitPoolKey(b);

/** Adds or replaces `hold` in `outbox`, pruning holds already expired by `at`. */
export const withLimitHold = (outbox: OutboxState, hold: LimitHold, at: number): OutboxState => ({
  ...outbox,
  limitHolds: [
    ...activeHolds(outbox.limitHolds, at).filter((each) => !sameLimitKey(each, hold)),
    hold,
  ],
});

/** Marks `lifted` holds ended at `now` so `onLimitReset` clears them. */
export const withLiftedHolds = (
  outbox: OutboxState,
  lifted: ReadonlyArray<LimitHold>,
  now: number,
): OutboxState => ({
  ...outbox,
  limitHolds: (outbox.limitHolds ?? []).map((hold) =>
    lifted.some((each) => sameLimitKey(each, hold))
      ? { ...hold, until: Math.min(hold.until, now) }
      : hold,
  ),
});

/** Updates a held brief after re-checking its limit at release time. */
export const refreshedHeldBrief = (brief: StoredHeldBrief, limit: LimitRecord): StoredHeldBrief => {
  const {
    permissionSince: _since,
    retryAt: _r,
    waitsForSlot: _w,
    releasedEarly: _e,
    quota: _q,
    scope: _s,
    ...rest
  } = brief;
  return {
    ...rest,
    agent: limit.agent,
    window: limit.window,
    ...limitScopeFields(limit),
    usedPct: usedPct(limit.utilization),
    until: limitExpiresAt(limit),
  };
};

/** Updates a held brief when the orchestrator retargets it onto another model. */
export const retargetedHeldBrief = (
  brief: StoredHeldBrief,
  input: StoredHeldBrief["input"],
  agent: string,
  now: number,
  limit: LimitRecord | undefined,
): StoredHeldBrief => {
  const {
    permissionSince: _since,
    retryAt: _r,
    waitsForSlot: _w,
    breaker: _b,
    releasedEarly: _e,
    quota: _q,
    scope: _s,
    ...rest
  } = brief;
  return {
    ...rest,
    input,
    agent,
    until: limit === undefined ? now : limitExpiresAt(limit),
    ...(limit === undefined
      ? { usedPct: 0 }
      : {
          window: limit.window,
          ...limitScopeFields(limit),
          usedPct: usedPct(limit.utilization),
        }),
  };
};

/** The subscription limits currently applying to a stored held brief. */
export const limitsForHeldBrief = (
  readings: ReadonlyArray<LimitRecord>,
  brief: Pick<StoredHeldBrief, "agent" | "quota">,
  now: number,
): ReadonlyArray<LimitRecord> =>
  subscriptionLimits(
    readings,
    new Set([brief.agent]),
    now,
    brief.agent === "antigravity" ? (brief.quota === "3p" ? "claude" : brief.quota) : undefined,
  );

/** Roster alternatives available when `chosen` is stopped by a limit. */
export const routeAlternativesOf = (input: {
  readonly roster: ReadonlyArray<RosterModel>;
  readonly unavailable: ReadonlyMap<number, string>;
  readonly chosen: Pick<ModelRef, "agent" | "model" | "profileId">;
  readonly readings: ReadonlyArray<LimitRecord>;
  readonly holds: ReadonlyArray<LimitHold> | undefined;
  readonly now: number;
}): Array<RouteAlternative> => {
  const { roster, unavailable, chosen, readings, holds, now } = input;
  return roster.flatMap((entry, index): Array<RouteAlternative> => {
    if (unavailable.has(index) || !admittedForRole(entry.agent, "worker")) return [];
    if (
      entry.agent === chosen.agent &&
      entry.model === chosen.model &&
      entry.profileId === chosen.profileId
    )
      return [];
    const gateway = entry.profileId !== undefined;
    const samePool =
      entry.agent === chosen.agent &&
      !(
        chosen.agent === "antigravity" &&
        isAntigravityGeminiModel(chosen.model) !== isAntigravityGeminiModel(entry.model)
      );
    if (!gateway && samePool) return [];
    if (
      !gateway &&
      agentStopped(
        subscriptionLimits(readings, new Set([entry.agent]), now, entry.model),
        holds,
        entry.agent,
        now,
        entry.model,
      )
    )
      return [];
    return [
      {
        model: rosterName(entry),
        ...(entry.useFor === undefined || entry.useFor.trim() === ""
          ? {}
          : { useFor: entry.useFor.trim() }),
        ...(gateway ? { gateway: true as const } : {}),
      },
    ];
  });
};

export const withWorkerResume = (
  outbox: OutboxState,
  id: ThreadId,
  wait: Pick<LimitWait, "account" | "kind" | "since">,
): OutboxState => {
  const limited = outbox.limited;
  if (limited) {
    if (limited.resumed.includes(id)) return outbox;
    return { ...outbox, limited: { ...limited, resumed: [...limited.resumed, id] } };
  }
  if (wait.kind !== "limit" || !wait.account.startsWith("antigravity//")) return outbox;
  const keys = outbox.noteKeys ?? [];
  const key = `limit-resume:${id}:${wait.since}`;
  if (keys.includes(key)) return outbox;
  return {
    ...withNotes(outbox, [`Worker ${id} resumed after a usage limit.`]),
    noteKeys: [...keys, key].slice(-NOTE_KEYS_KEPT),
  };
};

import type { AgentFailure, LimitWait, Thread } from "@gram/contracts";

export const onBackup = ({ model, limitWait }: Thread) =>
  model.agent === limitWait?.backup?.agent && model.model === limitWait.backup.model;

/** A usage limit that lifts sooner than this is waited out rather than moved from. */
export const BACKUP_MIN_WAIT_MS = 10 * 60_000;

/** The retries of a provider that says no reset time before the thread moves. */
export const BACKUP_AFTER_RETRIES = 2;

const SERVER_CODES: ReadonlySet<string> = new Set(["internalServerError", "server_error"]);

/** A gateway holding a run at its own spend cap, with a 429: a backup would share that cap. */
export const heldAtCap = (detail: string): boolean => /\bspend cap\b/i.test(detail);

/**
 * Whether `failure` is the provider being down rather than declining this work: it can't be
 * reached, is overloaded or failed on its side. A safety refusal, a spend cap, a lost sign-in and a
 * model it doesn't have are none of these: a person decides those.
 */
export const isOutage = (failure: AgentFailure): boolean =>
  failure.retryable &&
  (failure.kind === "network" ||
    failure.kind === "rateLimit" ||
    (failure.kind === "unknown" &&
      ((failure.httpStatus ?? 0) >= 500 ||
        (failure.code !== undefined && SERVER_CODES.has(failure.code)))));

/**
 * The backup a stopped thread moves to: the first of its profile's `fallbacks` after the one it is
 * on, so it never goes back and forth. `wait` is the wait the failure would otherwise be; with none,
 * the turn would end failed. A usage limit is the whole login's, so a fallback on the same agent is
 * no way out of one. None for an orchestrator, whose fresh session is its own handoff's, nor a fork
 * or a thread that is archived or mid-switch, which can't start fresh.
 */
export const backupOf = (
  thread: Pick<Thread, "model" | "role" | "profile" | "forkedFrom" | "parked" | "sessionSwitch">,
  failure: AgentFailure,
  wait: Pick<LimitWait, "kind" | "attempt" | "resumeAt"> | undefined,
  now: number,
): LimitWait["backup"] => {
  if (
    thread.model.profileId !== undefined ||
    thread.role === "orchestrator" ||
    thread.forkedFrom !== undefined ||
    thread.sessionSwitch !== undefined ||
    thread.parked
  )
    return undefined;
  const why =
    wait?.kind === "limit"
      ? wait.resumeAt - now > BACKUP_MIN_WAIT_MS
        ? "limit"
        : undefined
      : wait === undefined
        ? isOutage(failure)
          ? "outage"
          : undefined
        : wait.attempt > BACKUP_AFTER_RETRIES
          ? "outage"
          : undefined;
  if (why === undefined) return undefined;
  const own = thread.model;
  const all = (thread.profile?.fallbacks ?? []).map((each) => ({
    ...each,
    agent: each.agent ?? own.agent,
  }));
  const on = all.findIndex((each) => each.agent === own.agent && each.model === own.model);
  const next = all
    .slice(on + 1)
    .find((each) => each.agent !== own.agent || (why === "outage" && each.model !== own.model));
  return next === undefined ? undefined : { ...next, why };
};

import {
  ROUTINE_EVENTS_PENDING_MAX,
  ROUTINE_EVENTS_SEEN_MAX,
  type RoutineEvent,
  type RoutineTriggerState,
} from "@gram/contracts";
import type { EventLook } from "./events.ts";

/** How many looks in a row may fail to tell before the routine says so. */
export const ROUTINE_LOOK_MISSES_TOLD = 6;

const MISSES_PROBLEM =
  "Gram couldn't check the last few times: GitHub or the registry didn't answer (offline, signed out, rate-limited or out of the background allowance).";

/**
 * `events` (and `more` counted) put back to wait, as a run that never started leaves them: ahead of
 * what waits, the oldest dropped and counted past `ROUTINE_EVENTS_PENDING_MAX`.
 */
export const requeued = (
  trigger: RoutineTriggerState | undefined,
  events: ReadonlyArray<RoutineEvent>,
  more: number,
): RoutineTriggerState => {
  const was = trigger ?? {};
  if (events.length === 0 && more === 0) return was;
  const known = new Set((was.pending ?? []).map((event) => event.key));
  const queued = [...events.filter((event) => !known.has(event.key)), ...(was.pending ?? [])];
  const over = Math.max(0, queued.length - ROUTINE_EVENTS_PENDING_MAX);
  const pending = queued.slice(over);
  const dropped = (was.dropped ?? 0) + over + more;
  const { pending: _pending, dropped: _dropped, ...rest } = was;
  return {
    ...rest,
    ...(pending.length === 0 ? {} : { pending }),
    ...(dropped === 0 ? {} : { dropped }),
  };
};

/**
 * An event routine's watch with one look merged in. A look that couldn't tell changes nothing but
 * its count of misses, and past `ROUTINE_LOOK_MISSES_TOLD` in a row says so; one that couldn't
 * look says why. The first look seeds: what is there is seen, none of it pending; so does a look at
 * another `target` than the seeded one (its repository changed), whatever waited for the old one
 * dropped. After it, each key neither seen nor waiting is seen now and waits in `pending`. Keys the
 * look still sees stay seen however many come after them; others age out past
 * `ROUTINE_EVENTS_SEEN_MAX`.
 */
export const mergeLook = (
  trigger: RoutineTriggerState | undefined,
  look: EventLook,
  now: number,
): RoutineTriggerState => {
  const was = trigger ?? {};
  if (look === undefined) {
    const misses = (was.misses ?? 0) + 1;
    return {
      ...was,
      misses,
      ...(misses >= ROUTINE_LOOK_MISSES_TOLD ? { problem: MISSES_PROBLEM } : {}),
    };
  }
  const { misses: _misses, ...counted } = was;
  if ("problem" in look) return { ...counted, problem: look.problem, lookedAt: now };
  const { problem: _problem, ...rest } = counted;
  const retarget = rest.seeded === true && look.target !== undefined && rest.target !== look.target;
  const visible = [...new Set(look.items.map((item) => item.key))];
  const shown = new Set(visible);
  const baseline = look.baseline ?? (retarget ? undefined : rest.baseline);
  const {
    seeded: _seeded,
    seen: _seen,
    pending: _pending,
    dropped: _dropped,
    baseline: _baseline,
    target: _target,
    ...kept
  } = rest;
  const base = {
    ...kept,
    lookedAt: now,
    ...(baseline === undefined ? {} : { baseline }),
    ...(look.target === undefined ? {} : { target: look.target }),
  };
  if (rest.seeded !== true || retarget) {
    return { ...base, seeded: true, seen: visible.slice(-ROUTINE_EVENTS_SEEN_MAX) };
  }
  const known = new Set([...(rest.seen ?? []), ...(rest.pending ?? []).map((e) => e.key)]);
  const fresh = look.items.filter(
    (item, at, all) =>
      !known.has(item.key) && all.findIndex((each) => each.key === item.key) === at,
  );
  const queued = [...(rest.pending ?? []), ...fresh];
  const over = Math.max(0, queued.length - ROUTINE_EVENTS_PENDING_MAX);
  const dropped = (rest.dropped ?? 0) + over;
  const pending = queued.slice(over);
  const seen = [...(rest.seen ?? []).filter((key) => !shown.has(key)), ...visible]
    .filter((key, at, all) => all.indexOf(key) === at)
    .slice(-ROUTINE_EVENTS_SEEN_MAX);
  return {
    ...base,
    seeded: true,
    seen,
    ...(pending.length === 0 ? {} : { pending }),
    ...(dropped === 0 ? {} : { dropped }),
  };
};

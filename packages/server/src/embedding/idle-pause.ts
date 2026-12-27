import { fieldsOf } from "@gram/contracts";
import {
  type IdleSpan,
  type MachineKind,
  percentile,
  resumeSegments,
  type ResumeTiming,
  SPAN_GAP_MS,
  type WaitTrigger,
} from "./idle-measure.ts";

/**
 * Idle pause of a worker machine, the step after the measurement (`idle-measure.ts`): a machine
 * this server was given on demand is asked paused at its provider (`POST /hosts/pause`) once it
 * has been `eligible` for `PAUSE_AFTER_MS` in a row, carries one worker alone, and that worker
 * waits only on what this server receives without the machine: its pull request's CI or review, or
 * a `schedule_wake`. The provider readies the machine to stop with the stop handshake, unforced,
 * and keeps it running when that finds work in hand or work that would be lost; otherwise its
 * compute goes and its disk stays. It comes back as any stopped machine does: a session that wants
 * it waits for it, and its provider starts it again (`StopMarks.wanting`), its scheduled wakes
 * asking for it early (`pre-wake.ts`). A relayed machine, whose wakes a desktop holds, is paused by
 * the desktop's own server (`signed-in-pause.ts`), whatever its worker waits on, since only that
 * server's word keeps it up while the app is open. Each pause is followed until its wake's first turn, for the hourly measurement.
 */

/**
 * How long a machine passes every gate of the pilot in a row, in one run of it, before it is asked
 * paused: a failed gate, a missed sample or another run starts the count again (`streakAfter`).
 */
export const PAUSE_AFTER_MS = 10 * 60_000;
/** What a hosted machine's worker may wait on: only what this server receives with the machine away. */
export const PAUSE_TRIGGERS: ReadonlySet<WaitTrigger> = new Set(["ciReview", "scheduleWake"]);
/** A machine with a timed wake due within this is left up: it would be asked back at once. */
export const PAUSE_WAKE_SOON_MS = 10 * 60_000;
/** How long after a pause the provider refused or kept the machine for, it is asked again. */
export const PAUSE_AGAIN_MS = 10 * 60_000;
/** How long nothing is asked paused after the provider said it pauses none. */
export const PAUSE_NOT_OFFERED_MS = 60 * 60_000;
/** How long an accepted pause may take to take the machine away before it counts as kept. */
export const PAUSE_SETTLE_MS = 15 * 60_000;
/** How long a paused machine may owe work no one asked it back for before that wake is lost. */
export const LOST_WAKE_MS = 2 * 60_000;

/** One machine's look at a sample, for whether to ask it paused now. */
export interface PauseLook {
  readonly kind: MachineKind;
  /** Which run of the machine it is (its id and since when it is online): a new one starts afresh. */
  readonly incarnation: string;
  /** Its host readies a stop unforced with what runs detached on it too (`stop-detached`). */
  readonly hostPauses: boolean;
  /** Its span at this sample: what it read. */
  readonly span: IdleSpan | undefined;
  /** Its threads still at work: whether each is a worker, and placed to be shared. */
  readonly atWork: ReadonlyArray<{ readonly worker: boolean; readonly shared?: boolean }>;
  /** A spawn is on its way to it (`reservedSeats`). */
  readonly reserved: boolean;
  /** Its stop marks: wanted by a session, readied to stop, owed a resume, or said to be moving. */
  readonly marked: boolean;
  /** The soonest any of its threads' wakes is due, epoch ms. */
  readonly nextWakeAt?: number | undefined;
  /** When it was last asked paused, and when that ask may be followed by another. */
  readonly againAt?: number | undefined;
}

export type PauseHeld = "oldHost" | "notEligible" | "trigger" | "shared" | "marked" | "wakeSoon";

export type PauseDecision =
  | { readonly pause: true }
  | { readonly pause: false; readonly why: PauseHeld | "tooSoon" | "askedLately" };

/** The pilot's gate a machine fails at this sample, if it fails one: none but time is left. */
export const pauseHeld = (look: PauseLook, now: number): PauseHeld | undefined => {
  const { span } = look;
  if (!look.hostPauses) return "oldHost";
  if (span === undefined || span.state !== "eligible") return "notEligible";
  if (
    look.kind === "hosted" &&
    (span.triggers.length === 0 || span.triggers.some((each) => !PAUSE_TRIGGERS.has(each)))
  )
    return "trigger";
  const [only, ...more] = look.atWork;
  if (only?.worker !== true || only.shared === true || more.length > 0 || look.reserved)
    return "shared";
  if (look.marked) return "marked";
  if (look.nextWakeAt !== undefined && look.nextWakeAt - now < PAUSE_WAKE_SOON_MS)
    return "wakeSoon";
  return undefined;
};

/** Since when a machine has passed every gate of the pilot, sample after sample, in one run. */
export interface PauseStreak {
  readonly incarnation: string;
  readonly since: number;
  readonly last: number;
}

/**
 * A machine's streak after a look at `now`: none once it fails a gate (`pauseHeld`); begun afresh
 * when it is another run of the machine, or the last sample is too long ago to vouch for the time
 * between (`SPAN_GAP_MS`); else the same streak, seen again.
 */
export const streakAfter = (
  before: PauseStreak | undefined,
  look: PauseLook,
  now: number,
): PauseStreak | undefined => {
  if (pauseHeld(look, now) !== undefined) return undefined;
  return before !== undefined &&
    before.incarnation === look.incarnation &&
    now >= before.last &&
    now - before.last <= SPAN_GAP_MS
    ? { ...before, last: now }
    : { incarnation: look.incarnation, since: now, last: now };
};

/** Whether to ask a machine paused now, its streak being `streak` (`streakAfter`), or why not. */
export const pauseDecision = (
  look: PauseLook,
  streak: PauseStreak | undefined,
  now: number,
): PauseDecision => {
  const held = pauseHeld(look, now);
  if (held !== undefined) return { pause: false, why: held };
  if (streak === undefined || now - streak.since < PAUSE_AFTER_MS)
    return { pause: false, why: "tooSoon" };
  if (look.againAt !== undefined && now < look.againAt) return { pause: false, why: "askedLately" };
  return { pause: true };
};

/** How the provider answered a pause. */
export type PauseAnswer =
  | { readonly kind: "accepted" }
  | { readonly kind: "refused"; readonly code: string }
  | { readonly kind: "notOffered" }
  | { readonly kind: "failed" };

/**
 * The provider's answer to `POST /hosts/pause`, by its status and `code`. A `404` is a provider
 * that pauses nothing, unless its `code` is `no_machine`: it holds no such machine to pause.
 */
export const pauseAnswerOf = (status: number, body: unknown): PauseAnswer => {
  const code = fieldsOf(body).get("code");
  if (status >= 200 && status < 300) return { kind: "accepted" };
  if (status === 404 && code !== "no_machine") return { kind: "notOffered" };
  if (status >= 400 && status < 500 && status !== 429)
    return { kind: "refused", code: typeof code === "string" ? code.slice(0, 40) : `${status}` };
  return { kind: "failed" };
};

/**
 * One pause, followed from its ask to its wake's first turn. `pausedAt`: its machine went away;
 * `keptAt`: it stayed, its flush having kept it (`PAUSE_SETTLE_MS`). Its wake is the machine's
 * first cold wake after it; `lost` says it was given up on (`abandoned`) or that work waited on
 * the machine with no one asking it back (`unasked`). `restoreErrors`: its threads whose folders
 * its resume couldn't put back.
 */
export interface PauseRecord {
  readonly machine: string;
  readonly askedAt: number;
  readonly answer: PauseAnswer["kind"];
  readonly code?: string;
  readonly pausedAt?: number;
  readonly keptAt?: number;
  /** It was seen online again after it was paused: the pause is over, its wake or no wake. */
  readonly backAt?: number;
  readonly wake?: ResumeTiming;
  readonly lost?: "abandoned" | "unasked";
  readonly restoreErrors?: number;
}

/** The pause of `machine` still followed: accepted, and neither kept nor back nor woken from. */
export const openPause = (
  pauses: ReadonlyArray<PauseRecord>,
  machine: string,
): PauseRecord | undefined =>
  pauses.findLast(
    (each) =>
      each.machine === machine &&
      each.answer === "accepted" &&
      each.keptAt === undefined &&
      each.backAt === undefined &&
      each.wake === undefined,
  );

/**
 * The pause a cold wake of `machine` (`wake`) was the wake of: the latest that took it away and
 * has no wake yet, asked before the wake was wanted (a wake wanted while it was stopping is its
 * own), and not back before it was wanted.
 */
export const pauseWokenBy = (
  pauses: ReadonlyArray<PauseRecord>,
  wake: ResumeTiming,
): PauseRecord | undefined =>
  pauses.findLast(
    (each) =>
      each.machine === wake.machine &&
      each.pausedAt !== undefined &&
      each.wake === undefined &&
      each.askedAt <= wake.wakeAt &&
      (each.backAt === undefined || wake.wakeAt <= each.backAt),
  );

/**
 * What a machine's look says of its open pause, once a second; undefined when nothing changed. It
 * is paused once it is away after its stop handshake readied it (`readied`, at or after the ask):
 * a connection that drops and dials again, as a relay's drain asks, is no pause. Paused, it is
 * back once it is online again, and its wake lost (`unasked`) once work has waited on it for
 * `LOST_WAKE_MS` with nothing wanting it.
 */
export const followPause = (
  pause: PauseRecord,
  look: {
    readonly online: boolean;
    /** Readied to stop since the pause was asked (`StopMarks.stoppedAt`). */
    readonly readied: boolean;
    readonly wanted: boolean;
    /** Its threads have owed it work (a queued message, a wake past due) since then, epoch ms. */
    readonly owedSince?: number | undefined;
  },
  now: number,
): PauseRecord | undefined => {
  if (pause.pausedAt === undefined) {
    if (!look.online && look.readied) return { ...pause, pausedAt: now };
    return now - pause.askedAt >= PAUSE_SETTLE_MS ? { ...pause, keptAt: now } : undefined;
  }
  if (look.online) return { ...pause, backAt: now };
  if (
    pause.lost === undefined &&
    !look.online &&
    !look.wanted &&
    look.owedSince !== undefined &&
    now - look.owedSince >= LOST_WAKE_MS
  )
    return { ...pause, lost: "unasked" };
  return undefined;
};

/** The pause with its machine's wake recorded, and what its resume couldn't put back. */
export const wokeFromPause = (
  pause: PauseRecord,
  wake: ResumeTiming,
  restoreErrors: number,
): PauseRecord => ({
  ...pause,
  wake,
  ...(wake.outcome === "abandoned" && pause.lost === undefined ? { lost: "abandoned" } : {}),
  ...(restoreErrors > 0 ? { restoreErrors } : {}),
});

const spread = (values: ReadonlyArray<number>) => ({
  count: values.length,
  ...(values.length === 0
    ? {}
    : {
        p50Ms: percentile(values, 50)!,
        p95Ms: percentile(values, 95)!,
        maxMs: Math.max(...values),
      }),
});

/**
 * What the pauses asked between `from` and `to` came to: how many were asked and how each was
 * answered, how many took their machine away and how many it kept, the paused machine-minutes,
 * the wakes (those asked for ahead of work, `noWork`, apart), the lost wakes and the restore
 * errors, and the wakes' segments, `session` being the time from ready to the first turn of the
 * work that waited on the machine (`idle-measure.ts`).
 */
export const summarizePauses = (pauses: ReadonlyArray<PauseRecord>, from: number, to: number) => {
  const asked = pauses.filter((each) => each.askedAt >= from && each.askedAt < to);
  const refused: Record<string, number> = {};
  for (const each of asked)
    if (each.answer === "refused" && each.code !== undefined)
      refused[each.code] = (refused[each.code] ?? 0) + 1;
  const wakes = asked.flatMap((each) => (each.wake === undefined ? [] : [each.wake]));
  const segment = (name: keyof ReturnType<typeof resumeSegments>) =>
    spread(
      wakes.flatMap((wake) => {
        const value = resumeSegments(wake)[name];
        return value === undefined ? [] : [value];
      }),
    );
  let pausedMs = 0;
  for (const each of pauses) {
    if (each.pausedAt === undefined) continue;
    const end = Math.min(to, each.wake?.wakeAt ?? to);
    pausedMs += Math.max(0, end - Math.max(from, each.pausedAt));
  }
  return {
    asked: asked.length,
    accepted: asked.filter((each) => each.answer === "accepted").length,
    refused,
    notOffered: asked.filter((each) => each.answer === "notOffered").length,
    failed: asked.filter((each) => each.answer === "failed").length,
    paused: asked.filter((each) => each.pausedAt !== undefined).length,
    noWorkWakes: wakes.filter((wake) => wake.outcome === "noWork").length,
    kept: asked.filter((each) => each.keptAt !== undefined).length,
    pausedMinutes: Math.round((pausedMs / 60_000) * 10) / 10,
    wakes: wakes.length,
    lostWakes: asked.filter((each) => each.lost !== undefined).length,
    restoreErrors: asked.reduce((sum, each) => sum + (each.restoreErrors ?? 0), 0),
    resume: {
      total: segment("total"),
      machine: segment("machine"),
      worktree: segment("worktree"),
      session: segment("session"),
    },
  };
};

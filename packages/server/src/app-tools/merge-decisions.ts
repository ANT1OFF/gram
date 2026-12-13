import {
  AppToolError,
  type MergeIntent,
  type Thread,
  type ThreadId,
  type ThreadNotFound,
} from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { bindingOf } from "../git/extra-prs.ts";
import type { MergeWhenReadyShape } from "../git/merge-when-ready.ts";
import {
  type MergeAtStake,
  MergeDecisionAtStake,
  type MergeDecisionUnrecorded,
  type PrMergeDecision,
} from "../persistence/pr-merge-decisions.ts";
import type { ActionRefused } from "../embedding/guard.ts";
import { MergeVetoNotes, type VetoNotes } from "../persistence/merge-default.ts";
import type { ThreadEdit } from "../runtime/thread-edit.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";

type PrRef = { readonly repo: string; readonly number: number };

/** Writes one merge decision durably: `ThreadStore.recordPrMergeDecision`. */
export type RecordDecision = (
  decision: PrMergeDecision,
) => Effect.Effect<void, MergeDecisionUnrecorded>;

/**
 * The pull request a gated tool call decides the merge of, and the thread whose binding carries
 * it: absent when the calling thread doesn't bind it (a stop on a PR it never followed).
 */
export interface MergeDecisionTarget extends PrRef {
  readonly owner?: ThreadId | undefined;
}

/** `pr` as `thread` stands toward it: its owner when it binds it, none otherwise. */
export const decisionTarget = (thread: Thread, pr: PrRef): MergeDecisionTarget => ({
  repo: pr.repo,
  number: pr.number,
  ...(bindingOf(thread, pr) === undefined ? {} : { owner: thread.id }),
});

/**
 * What a card or the embedding app's policy decides on, for a gated call: the merge it would
 * enable. Turning a merge off decides none, so a person refusing that never reads as declining the
 * merge, and never replaces a stop already recorded.
 */
export const enablingTarget = (
  enabled: boolean,
  thread: Thread,
  pr: PrRef,
): MergeDecisionTarget | undefined => (enabled ? decisionTarget(thread, pr) : undefined);

/**
 * What an accepted `merge_when_ready` call decided, read from the thread as the store will write
 * it. A disable is `stopped`, bound or not. An enable is `held` (a hold or an `after` list) or
 * `armed`, and only when the written binding carries the intent this call set (`setAt`): an edit
 * the store's guards undid, restoring an earlier binding, decides nothing.
 */
export const intentDecision = (
  written: Thread,
  pr: PrRef,
  enabled: boolean,
  actor: string,
  setAt: number,
): PrMergeDecision | undefined => {
  const target = decisionTarget(written, pr);
  if (!enabled) return { ...target, kind: "stopped", actor };
  const intent = bindingOf(written, pr)?.mergeWhenReady;
  if (intent?.setAt !== setAt) return undefined;
  return { ...target, kind: isHeld(intent) ? "held" : "armed", actor };
};

/** An intent that keeps its merge waiting on a hold or on other pull requests. */
export const isHeld = (intent: MergeIntent | undefined): boolean =>
  intent?.hold !== undefined || (intent?.after ?? []).length > 0;

/**
 * What Gram's own approval card ending unapproved decided, beyond what its ending recorded: a
 * withdrawn, moot or unavailable card, or one whose answer wasn't recorded, is `uncertain`. A
 * person's rejection was recorded as it was answered (`MergeDecisionAtStake`), once, and isn't
 * again. Any other failure (the tool's own) decides nothing.
 */
export const cardDecision = (
  error: AppToolError,
  target: MergeDecisionTarget,
): PrMergeDecision | undefined => {
  if (error.approvalRequired !== true) return undefined;
  const resolution = error.approvalResolution;
  if (resolution?.origin === "user" && resolution.reason === "rejected") return undefined;
  return { ...target, kind: "uncertain", actor: resolution?.origin ?? "unknown" };
};

/**
 * What the embedding app's guard refusing a merge decided: its policy or a person on its card
 * `declined` it, unless nobody decided (the hook unreachable, slow or unreadable, a card withdrawn
 * or answered only by people it doesn't take), which is `uncertain`.
 */
export const hostDecision = (
  refused: ActionRefused,
  target: MergeDecisionTarget,
): PrMergeDecision => ({
  ...target,
  kind: refused.undecided === true ? "uncertain" : "declined",
  actor: "host",
});

/**
 * Runs a gated call with the merge it decides at stake (`MergeDecisionAtStake`), so a card it
 * raises reserves the pull request before it is shown and keeps a rejection as it is answered.
 */
export const atStake =
  (target: MergeDecisionTarget | undefined, decliner: MergeAtStake["decliner"]) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    target === undefined
      ? effect
      : effect.pipe(Effect.provideService(MergeDecisionAtStake, { pr: target, decliner }));

/**
 * `effect` with no merge decision at stake: what a gated call's own handler runs, so a card it
 * raises for something else (a repository's setup, say) neither reserves nor declines the merge.
 */
export const offStake = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  effect.pipe(Effect.provideService(MergeDecisionAtStake, undefined));

/** What is added to an error whose decision Gram couldn't record: nothing when it could. */
export const unrecordedNote = (unrecorded: MergeDecisionUnrecorded | undefined): string =>
  unrecorded === undefined
    ? ""
    : ` Gram couldn't record this on the pull request's merge record: ${unrecorded.message}`;

/**
 * Records `decided` where there is a decision and a writer, then fails with `error`: as it was,
 * or, when the record failed, as `noted` makes it with what didn't happen. The caller's error is
 * never replaced by the record's, and a veto is never reported recorded when it wasn't.
 */
export const recordThenFail = <E>(
  record: RecordDecision | undefined,
  decided: PrMergeDecision | undefined,
  error: E,
  noted: (note: string) => E,
): Effect.Effect<never, E> =>
  decided === undefined || record === undefined
    ? Effect.fail(error)
    : record(decided).pipe(
        Effect.matchEffect({
          onSuccess: () => Effect.fail(error),
          onFailure: (unrecorded) => Effect.fail(noted(unrecordedNote(unrecorded))),
        }),
      );

/**
 * Records a decision taken before acting on GitHub. A veto (a stop or a hold) goes ahead whatever
 * the write did, and gets back the write that didn't commit, to report once GitHub has been told;
 * anything else Gram can't record first, it doesn't do.
 */
export const recordFirst = (
  recording: Effect.Effect<void, MergeDecisionUnrecorded>,
  veto: boolean,
  tool: string,
): Effect.Effect<MergeDecisionUnrecorded | undefined, AppToolError> =>
  recording.pipe(
    Effect.matchEffect({
      onSuccess: () => Effect.succeed(undefined),
      onFailure: (unrecorded) =>
        veto
          ? Effect.succeed(unrecorded)
          : Effect.fail(
              new AppToolError({
                tool,
                message: `Nothing was done: Gram records a merge decision before acting on it.${unrecordedNote(unrecorded)}`,
              }),
            ),
    }),
  );

/**
 * Fails a veto that took effect with what of it didn't: its record, when that wasn't written, and
 * `also`, anything else left undone. Nothing when all of it was done.
 */
export const vetoUnrecorded = (
  unrecorded: MergeDecisionUnrecorded | undefined,
  tool: string,
  what: string,
  also?: string,
): Effect.Effect<void, AppToolError> =>
  unrecorded === undefined && also === undefined
    ? Effect.void
    : Effect.fail(
        new AppToolError({
          tool,
          message: [
            `${what} took effect.`,
            unrecorded === undefined
              ? undefined
              : `It isn't on the pull request's merge record: ${unrecorded.message}`,
            also,
            `Call ${tool} again to ${unrecorded === undefined ? "finish" : "record"} it.`,
          ]
            .filter((part) => part !== undefined)
            .join(" "),
        }),
      );

/** Runs a step a veto still needs once it took effect, and what of it failed as `what` says. */
export const leftUndone = (
  step: Effect.Effect<void>,
  what: string,
): Effect.Effect<string | undefined> =>
  step.pipe(
    Effect.as(undefined),
    Effect.catchCause((cause) => {
      const error = Cause.squash(cause);
      return Effect.succeed(`${what} (${error instanceof Error ? error.message : String(error)}).`);
    }),
  );

/** The error for a hold set where GitHub's own auto-merge may still be armed past it. */
export const holdStuck = (
  intent: MergeIntent | undefined,
  pr: string,
  stuck: string,
  unrecorded: MergeDecisionUnrecorded | undefined,
): AppToolError =>
  new AppToolError({
    tool: "merge_when_ready",
    message: `The ${intent?.hold === undefined ? "`after`" : "hold"} on ${pr} ${
      unrecorded === undefined
        ? "is recorded"
        : `is set, though not on the pull request's merge record (${unrecorded.message})`
    }, but GitHub's own auto-merge may still be armed on it and could merge it past that: ${stuck}. Call merge_when_ready again, or ask the user to turn auto-merge off on GitHub.`,
  });

/**
 * The guard's refusal, recorded (`hostDecision`) unless a person's rejection on the host's card
 * ended it, or the exchange's ending recorded it already (`ActionRefused.recorded`); its note says
 * so when a merge of the pull request was already launched.
 */
export const hostRefused = <E>(
  record: RecordDecision | undefined,
  refused: ActionRefused,
  target: MergeDecisionTarget | undefined,
  errorOf: (note: string) => E,
): Effect.Effect<never, E> =>
  Effect.suspend(() => {
    const decided =
      target === undefined || refused.recorded === true ? undefined : hostDecision(refused, target);
    if (decided === undefined || record === undefined) return Effect.fail(errorOf(""));
    const notes: VetoNotes = {};
    return record(decided).pipe(
      Effect.provideService(MergeVetoNotes, notes),
      Effect.matchEffect({
        onSuccess: () =>
          Effect.fail(errorOf(notes.inFlight === undefined ? "" : ` ${notes.inFlight}`)),
        onFailure: (unrecorded) => Effect.fail(errorOf(unrecordedNote(unrecorded))),
      }),
    );
  });

/** Gram's own card's error, recorded (`cardDecision`) where it decided anything. */
export const cardRefused = (
  record: RecordDecision | undefined,
  error: AppToolError,
  target: MergeDecisionTarget | undefined,
): Effect.Effect<never, AppToolError> =>
  recordThenFail(
    record,
    target === undefined ? undefined : cardDecision(error, target),
    error,
    (note) =>
      new AppToolError({
        tool: error.tool,
        message: `${error.message}${note}`,
        ...(error.approvalRequired === undefined
          ? {}
          : { approvalRequired: error.approvalRequired }),
        ...(error.approvalResolution === undefined
          ? {}
          : { approvalResolution: error.approvalResolution }),
      }),
  );

/**
 * A `merge_when_ready` write: the thread as written, with the decision that didn't commit when it
 * was applied without it (`unrecorded`); or, when neither could be written, both causes and
 * whether the call was a veto by what it would have left (`veto`).
 */
export type DecidingWrite =
  | { readonly thread: Thread; readonly unrecorded?: MergeDecisionUnrecorded | undefined }
  | {
      readonly thread?: undefined;
      readonly unrecorded: MergeDecisionUnrecorded;
      readonly unwritten: MergeDecisionUnrecorded;
      readonly veto: boolean;
    };

/**
 * Writes a `merge_when_ready` edit with its decision (`updateThreadDeciding`). When the decision
 * can't be written, the edit runs again on the thread as it is then, and is applied without its
 * record only if what it leaves is a veto (`vetoOf`: a stop, or an intent still held); anything
 * else isn't done and fails with the cause. Both writes keep SQL failures typed. `veto` is what
 * the caller asked for, for when the edit never ran. `edit` may run twice, so it sets whatever it
 * reports afresh each time.
 */
export const writeDeciding = (
  runtimes: Pick<ThreadRuntimesShape, "updateThreadDeciding">,
  id: ThreadId,
  edit: ThreadEdit,
  decide: (written: Thread) => PrMergeDecision | undefined,
  vetoOf: (next: Thread) => boolean,
  asked: { readonly tool: string; readonly veto: boolean },
  ...forwarded: [authorityCaller?: ThreadId, claimScan?: { readonly pr: PrRef }]
): Effect.Effect<DecidingWrite, AppToolError | ThreadNotFound> =>
  runtimes.updateThreadDeciding(id, edit, decide, ...forwarded).pipe(
    Effect.map((thread): DecidingWrite => ({ thread })),
    Effect.catchTag("MergeDecisionUnrecorded", (unrecorded) => {
      let veto: boolean | undefined;
      const vetoOnly: ThreadEdit = (t, context) => {
        const next = edit(t, context);
        veto = vetoOf(next);
        return veto ? next : t;
      };
      return runtimes
        .updateThreadDeciding(id, vetoOnly, () => undefined, ...forwarded)
        .pipe(
          Effect.matchEffect({
            onSuccess: (thread): Effect.Effect<DecidingWrite, AppToolError> =>
              veto === true
                ? Effect.succeed({ thread, unrecorded })
                : Effect.fail(
                    new AppToolError({
                      tool: asked.tool,
                      message: `Nothing was done: Gram records a merge decision before acting on it.${unrecordedNote(unrecorded)}`,
                    }),
                  ),
            onFailure: (unwritten) =>
              unwritten._tag === "MergeDecisionUnrecorded"
                ? Effect.succeed({ unrecorded, unwritten, veto: veto ?? asked.veto })
                : Effect.fail(unwritten),
          }),
        );
    }),
  );

/** The error for a veto neither written nor recorded, with what GitHub's side came to (`github`). */
export const vetoUnwritten = (
  tool: string,
  what: string,
  failed: {
    readonly unrecorded: MergeDecisionUnrecorded;
    readonly unwritten: MergeDecisionUnrecorded;
  },
  github: string | undefined,
): AppToolError =>
  new AppToolError({
    tool,
    message: `${what} wasn't saved: ${failed.unrecorded.message} Saving it without its record failed too: ${failed.unwritten.message}${github === undefined ? "" : ` ${github}`} Call ${tool} again.`,
  });

/**
 * `effect`'s result with what a veto it records came too late for (`launched`): a merge of its pull
 * request already launched (`mergeInFlight`), or, for a stop, one Gram saw land (`alreadyMerged`).
 */
export const vetoNoted = <A extends object, E, R>(effect: Effect.Effect<A, E, R>, stop: boolean) =>
  Effect.suspend(() => {
    const notes: VetoNotes = {};
    return effect.pipe(
      Effect.provideService(MergeVetoNotes, notes),
      Effect.map((result) => ({
        ...result,
        launched:
          notes.inFlight !== undefined
            ? { mergeInFlight: notes.inFlight }
            : stop && notes.landed !== undefined
              ? { alreadyMerged: notes.landed }
              : {},
      })),
    );
  });

/**
 * `merge_when_ready`'s write (`writeDeciding`, under `MergeWhenReady.mutate` when there is one):
 * the thread as written, with the decision that didn't commit when only that failed, and what to
 * add to a stop's result when a merge it comes too late for was already launched (`launched`). When neither
 * could be written and the call held its merge, GitHub's own auto-merge is turned off all the same,
 * and the call fails with both causes and what GitHub's side came to.
 */
export const writeIntent = (
  call: {
    readonly runtimes: Pick<ThreadRuntimesShape, "updateThreadDeciding">;
    readonly mergeWhenReady:
      | Pick<MergeWhenReadyShape, "mutate" | "stopGitHubAutoMerge">
      | undefined;
    readonly latest: Thread;
    readonly pr: PrRef;
    readonly enabled: boolean;
    readonly hold: string | undefined;
  },
  edit: ThreadEdit,
  decide: (written: Thread) => PrMergeDecision | undefined,
  ...forwarded: [authorityCaller?: ThreadId, claimScan?: { readonly pr: PrRef }]
) =>
  Effect.gen(function* () {
    const { mergeWhenReady, latest, pr, enabled } = call;
    const write = writeDeciding(
      call.runtimes,
      latest.id,
      edit,
      decide,
      (next) => !enabled || isHeld(bindingOf(next, pr)?.mergeWhenReady),
      {
        tool: "merge_when_ready",
        veto: !enabled || call.hold !== undefined || isHeld(bindingOf(latest, pr)?.mergeWhenReady),
      },
      ...forwarded,
    );
    const written = yield* vetoNoted(
      mergeWhenReady === undefined ? write : mergeWhenReady.mutate(latest.id, write, pr),
      !enabled,
    );
    if (written.thread !== undefined)
      return { thread: written.thread, unrecorded: written.unrecorded, launched: written.launched };
    const holding = enabled && written.veto;
    const stuck =
      holding && mergeWhenReady !== undefined
        ? yield* mergeWhenReady.stopGitHubAutoMerge(latest.id, pr)
        : undefined;
    return yield* vetoUnwritten(
      "merge_when_ready",
      enabled ? "The hold" : "The stop",
      written,
      holding
        ? `GitHub's own auto-merge on ${pr.repo}#${pr.number} ${stuck === undefined ? "is off" : `may still be armed: ${stuck}`}.`
        : undefined,
    );
  });

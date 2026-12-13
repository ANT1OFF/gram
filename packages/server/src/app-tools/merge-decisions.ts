import { AppToolError, type Thread, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { bindingOf } from "../git/extra-prs.ts";
import type {
  MergeDecisionUnrecorded,
  PrMergeDecision,
} from "../persistence/pr-merge-decisions.ts";
import type { ActionRefused } from "../embedding/guard.ts";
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
  const held = intent.hold !== undefined || (intent.after ?? []).length > 0;
  return { ...target, kind: held ? "held" : "armed", actor };
};

/**
 * What Gram's own approval card ending unapproved decided: a person's rejection is `declined`;
 * a withdrawn, moot or unavailable card, or one whose answer wasn't recorded, is `uncertain`. Any
 * other failure (the tool's own) decides nothing.
 */
export const cardDecision = (
  error: AppToolError,
  target: MergeDecisionTarget,
): PrMergeDecision | undefined => {
  if (error.approvalRequired !== true) return undefined;
  const resolution = error.approvalResolution;
  const declined = resolution?.origin === "user" && resolution.reason === "rejected";
  return {
    ...target,
    kind: declined ? "declined" : "uncertain",
    actor: declined ? "user" : (resolution?.origin ?? "unknown"),
  };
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

/** What is added to an error whose decision Gram couldn't record. */
export const unrecordedNote = (unrecorded: MergeDecisionUnrecorded): string =>
  ` Gram couldn't record this on the pull request's merge record: ${unrecorded.message}`;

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

/** Fails a veto that took effect but isn't on the merge record; nothing when it is. */
export const vetoUnrecorded = (
  unrecorded: MergeDecisionUnrecorded | undefined,
  tool: string,
  what: string,
): Effect.Effect<void, AppToolError> =>
  unrecorded === undefined
    ? Effect.void
    : Effect.fail(
        new AppToolError({
          tool,
          message: `${what} took effect, but isn't on the pull request's merge record: ${unrecorded.message} Call ${tool} again to record it.`,
        }),
      );

/** The guard's refusal, recorded (`hostDecision`) unless the guard already failed to record it. */
export const hostRefused = <E>(
  record: RecordDecision | undefined,
  refused: ActionRefused,
  target: MergeDecisionTarget | undefined,
  errorOf: (note: string) => E,
): Effect.Effect<never, E> =>
  refused.unrecorded === undefined
    ? recordThenFail(
        record,
        target === undefined ? undefined : hostDecision(refused, target),
        errorOf(""),
        errorOf,
      )
    : Effect.fail(errorOf(unrecordedNote(refused.unrecorded)));

/**
 * What the guard runs on each person's rejection of the host's card that it asks again after, so
 * a rejection is kept even when a later answer lets the call through.
 */
export const rejectionsOf = (
  record: RecordDecision | undefined,
  target: MergeDecisionTarget | undefined,
): Effect.Effect<void, MergeDecisionUnrecorded> | undefined =>
  record === undefined || target === undefined
    ? undefined
    : record({ ...target, kind: "declined", actor: "host" });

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
 * Writes a `merge_when_ready` edit with its decision (`updateThreadDeciding`). A veto (a stop or a
 * hold) whose record can't be written is applied without it all the same, as `updateThread`, and
 * comes back with what didn't commit (`unrecorded`); anything else that can't be recorded fails,
 * unwritten. `edit` may run twice, so it sets whatever it reports afresh each time.
 */
export const writeDeciding = (
  runtimes: Pick<ThreadRuntimesShape, "updateThread" | "updateThreadDeciding">,
  id: ThreadId,
  edit: ThreadEdit,
  decide: (written: Thread) => PrMergeDecision | undefined,
  veto: boolean,
  ...forwarded: [authorityCaller?: ThreadId, claimScan?: { readonly pr: PrRef }]
) =>
  runtimes.updateThreadDeciding(id, edit, decide, ...forwarded).pipe(
    Effect.map((thread): { thread: Thread; unrecorded: MergeDecisionUnrecorded | undefined } => ({
      thread,
      unrecorded: undefined,
    })),
    Effect.catchTag("MergeDecisionUnrecorded", (unrecorded) =>
      Effect.gen(function* () {
        if (!veto) return yield* unrecorded;
        return { thread: yield* runtimes.updateThread(id, edit, ...forwarded), unrecorded };
      }),
    ),
  );

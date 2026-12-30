import { samePr, type BoundPr, type MergeIntent, type Thread } from "@gram/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type { EventHub } from "../events/event-hub.ts";
import type { PendingMerge } from "../persistence/merge-fence.ts";
import type { ThreadStore } from "../persistence/thread-store.ts";
import type { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { prName } from "./check-texts.ts";
import type { PrRef } from "./extra-prs.ts";
import { refusalOf } from "./merge-refusals.ts";
import { APPROVAL_WAIT, NOT_APPROVED } from "./merge-texts.ts";

const APPROVAL_STANDS_MS = Duration.toMillis(Duration.hours(23));
const MOST_RECHECKS_APART = 5;
/** How many tries in a row may meet a passing fault before a wait for approval is given up. */
export const MOST_FAULTS_IN_A_ROW = 10;

const SERVER_FAULT = /^non-200 OK status code: 5\d\d\b/;

/**
 * What a launch came to: what `gh` said as it failed, that it was lost before it answered, or that
 * Gram couldn't read GitHub (`unread`) and so launched nothing.
 */
export type FailedLaunch = {
  readonly said: string;
  readonly lost: boolean;
  readonly unread?: boolean;
};

/** Whether a read of GitHub failed, Gram's or `gh`'s own, so that no merge was sent. */
export const failedAsItRead = ({ said, lost, unread }: FailedLaunch): boolean =>
  unread === true || (!lost && refusalOf(said)?.by === "gh");

/** Whether `pending` is an earlier try of this very merge, made while it waited for approval. */
export const triedWhileWaiting = (
  pending: PendingMerge,
  merge: { readonly thread: Thread; readonly pr: PrRef; readonly head: string } & {
    readonly intent: MergeIntent;
  },
): boolean =>
  pending.waitingSince !== undefined &&
  pending.threadId === merge.thread.id &&
  pending.head === merge.head &&
  pending.setAt === merge.intent.setAt &&
  samePr(pending.pr, merge.pr);

/**
 * What a new try's fence keeps of the wait it is made in. Once one try may have gone through
 * (`earlier`), that stays on record however the later ones end.
 */
export const keptOfWait = (
  since: number | undefined,
  earlier: PendingMerge | undefined,
): Pick<PendingMerge, "waitingSince" | "triedBefore"> => ({
  ...(since === undefined ? {} : { waitingSince: since }),
  ...(earlier !== undefined && (earlier.triedBefore === true || earlier.neverSent !== true)
    ? { triedBefore: true }
    : {}),
});

/** Since when a merge waits for a person's approval, by its thread or by its own unclear try. */
export const waitingSince = (
  bound: BoundPr,
  earlier: PendingMerge | undefined,
): number | undefined =>
  bound.mergeWaiting?.why === APPROVAL_WAIT ? bound.mergeWaiting.since : earlier?.waitingSince;

/**
 * What to do after a launch that failed: `asked` while a person's approval is awaited, `fault` when
 * a server's passing fault or a failed read met such a wait, and otherwise why the merge is given up.
 * A wait ends after a day, or after `MOST_FAULTS_IN_A_ROW`; a failed read isn't counted as one.
 */
export const afterFailure = (
  failed: FailedLaunch,
  wait: { readonly since: number | undefined; readonly faults: number; readonly now: number },
): "asked" | "fault" | { readonly why: string } => {
  const { said, lost } = failed;
  const asked = !lost && refusalOf(said)?.waitsForApproval === true;
  const passing =
    wait.since !== undefined && (lost || failedAsItRead(failed) || SERVER_FAULT.test(said.trim()));
  if (!asked && !passing) return { why: said };
  if (wait.since !== undefined && wait.now - wait.since >= APPROVAL_STANDS_MS)
    return { why: NOT_APPROVED };
  if (asked) return "asked";
  if (failedAsItRead(failed)) return "fault";
  return wait.faults + 1 < MOST_FAULTS_IN_A_ROW
    ? "fault"
    : { why: `its wait for approval met ${MOST_FAULTS_IN_A_ROW} faults in a row, last: ${said}` };
};

/** How long a waiting merge pauses before its next try, a little longer each time. */
export const pauseAfter = (tried: number, recheckMs: number) =>
  Effect.sleep(Duration.millis(recheckMs * Math.min(tried + 1, MOST_RECHECKS_APART)));

/**
 * Says that a wait for approval ended without a merge to whoever can act on it: the workspace's
 * orchestrator for its worker, else the person.
 */
export const tellWaitEnded = (
  {
    store,
    runtimes,
    hub,
  }: {
    readonly store: Pick<ThreadStore["Service"], "getWorkspace">;
    readonly runtimes: Pick<ThreadRuntimes["Service"], "sendNotice">;
    readonly hub: Pick<EventHub["Service"], "publish">;
  },
  thread: Thread,
  bound: PrRef,
  text: string,
) =>
  Effect.gen(function* () {
    const workspace =
      thread.workspaceId === undefined || thread.spawnedBy === undefined
        ? undefined
        : yield* store.getWorkspace(thread.workspaceId);
    const orchestrator = workspace?.workspace.orchestratorThreadId;
    if (orchestrator !== undefined && orchestrator !== thread.id)
      return yield* runtimes
        .sendNotice(orchestrator, `merge-wait-ended:${prName(bound)}`, {
          text: `On your worker “${thread.title}”: ${text}`,
          wordsFrom: [],
        })
        .pipe(Effect.asVoid);
    yield* hub.publish({
      type: "notify",
      kind: "error",
      title: `${prName(bound)} no longer waits for approval`,
      body: thread.title,
      threadId: thread.id,
    });
  }).pipe(
    Effect.catch((e) =>
      Effect.logWarning("merge_when_ready end of wait not told").pipe(
        Effect.annotateLogs({ threadId: thread.id, error: e.message }),
      ),
    ),
  );

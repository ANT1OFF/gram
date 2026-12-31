import { hostOf, type HostId, type Thread } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { StopMarks } from "./stop-marks.ts";
import { checkoutsOf } from "./stop-prepare.ts";
import { KEPT_WORK_GONE_REASON, NOTHING_KEPT } from "./stop.ts";

/**
 * A person had the thread's folder `cwd` on the machine made again from its branch or its pull
 * request, or anew without the earlier work (`afresh`): its session may open there now, though a
 * resume found nothing kept of it and held it off. A later resume finds nothing kept either, so it
 * would hold it off for good.
 *
 * Only a hold for having nothing kept is lifted. One whose saved work is still at the remote, or
 * can't be told, stays: opened on the branch alone, its next save would write over that work. So
 * does one with another folder still to come back. Work a stop kept that is gone from the remote too
 * holds a folder off until the person chose to go on without it, and stays held off when the thread
 * has another folder there: the hold gives one reason, which may be the other folder's, so this
 * one's work may still be at the remote.
 */
export const folderMadeAgain = (
  stops: Pick<StopMarks, "blocked" | "folderDone" | "isFolderOwed" | "keptOf" | "threadBack">,
  id: HostId,
  thread: Thread,
  { cwd, afresh }: { readonly cwd: string; readonly afresh: boolean },
  present: (cwd: string) => Effect.Effect<boolean>,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const why = stops.blocked(id, thread.id);
    const gone = afresh && why === KEPT_WORK_GONE_REASON;
    if (!gone && why?.includes(NOTHING_KEPT) !== true) return;
    const others = [
      ...new Set(
        checkoutsOf(thread)
          .filter((checkout) => hostOf(checkout) === id && checkout.path !== cwd)
          .map((checkout) => checkout.path),
      ),
    ];
    const known = stops.keptOf(id, thread.id, cwd)?.commit !== undefined;
    if (known && (!afresh || others.length > 0)) return;
    const back = yield* Effect.forEach(others, (other) =>
      stops.isFolderOwed(id, other) ? Effect.succeed(false) : present(other),
    );
    yield* Effect.try(() => {
      stops.folderDone(id, cwd);
      if (back.every(Boolean)) stops.threadBack(id, thread.id);
    });
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("a folder made again couldn't be marked back").pipe(
        Effect.annotateLogs({ hostId: id, threadId: thread.id, reason: String(error) }),
      ),
    ),
  );

/**
 * A thread just created in folders made for it while its machine puts other threads' folders back
 * has nothing to wait for: its session opens there now, not once every other folder is back. Only
 * where each of its folders there was made, or put back, since the machine came on this disk.
 */
export const openInNewFolders = (
  stops: Pick<
    StopMarks,
    "generation" | "isFolderConfirmed" | "isFolderOwed" | "owes" | "threadBack"
  >,
  thread: Thread,
): Effect.Effect<void> =>
  Effect.try(() => {
    for (const [id, checkouts] of Map.groupBy(checkoutsOf(thread), hostOf)) {
      if (!stops.owes(id)) continue;
      const generation = stops.generation(id);
      if (
        checkouts.every(
          ({ path }) => stops.isFolderConfirmed(id, path) && !stops.isFolderOwed(id, path),
        )
      )
        stops.threadBack(id, thread.id, generation);
    }
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("a new thread couldn't be marked ready on its machine").pipe(
        Effect.annotateLogs({ threadId: thread.id, reason: String(error) }),
      ),
    ),
  );

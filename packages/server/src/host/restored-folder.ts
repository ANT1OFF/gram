import { hostOf, type HostId, type Thread } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { StopMarks } from "./stop-marks.ts";
import { checkoutsOf } from "./stop-prepare.ts";
import { NOTHING_KEPT } from "./stop.ts";

/**
 * A person had the thread's folder `cwd` on the machine made again from its branch or its pull
 * request: its session may open there now, though a resume found nothing kept of it and held it
 * off. A later resume finds nothing kept either, so it would hold it off for good.
 *
 * Only a hold for having nothing kept is lifted. One whose saved work is still at the remote, or
 * can't be told, stays: opened on the branch alone, its next save would write over that work. So
 * does one with another folder still to come back.
 */
export const folderMadeAgain = (
  stops: Pick<StopMarks, "blocked" | "folderDone" | "isFolderOwed" | "keptOf" | "threadBack">,
  id: HostId,
  thread: Thread,
  cwd: string,
  present: (cwd: string) => Effect.Effect<boolean>,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (stops.blocked(id, thread.id)?.includes(NOTHING_KEPT) !== true) return;
    if (stops.keptOf(id, thread.id, cwd)?.commit !== undefined) return;
    const others = [
      ...new Set(
        checkoutsOf(thread)
          .filter((checkout) => hostOf(checkout) === id && checkout.path !== cwd)
          .map((checkout) => checkout.path),
      ),
    ];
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

import { isWorkflowUnsaved, WIP_LEASE_REFUSED, workflowRefused } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import type { EventHubShape } from "../events/event-hub.ts";
import type { ThreadStore } from "../persistence/thread-store.ts";
import type { StopMarks, UnsavedFolder } from "./stop-marks.ts";

/**
 * Why a folder's saves go on failing until a person acts, from a keep's note; undefined for a fault
 * that may be gone at the next one. A host from before `workflowUnsaved` passes on GitHub's words.
 */
export const unsavedCause = (note: string | undefined): UnsavedFolder["cause"] | undefined => {
  if (note === undefined) return undefined;
  if (note === WIP_LEASE_REFUSED) return "other-work";
  return isWorkflowUnsaved(note) || workflowRefused(note) !== undefined
    ? "workflow-files"
    : undefined;
};

const WHAT_TO_DO: Record<UnsavedFolder["cause"], string> = {
  "other-work":
    "the save at its remote holds other work of this thread, so Gram leaves that as it is. What this folder holds is on its machine alone. Commit it and push its branch, and it counts as saved; later work in it has to be pushed the same way.",
  "workflow-files":
    "GitHub refuses it from Gram, as its workflow files (.github/workflows) aren't the default branch's as they are now. It is on its machine alone. Merge the default branch into it, or, if you changed a workflow file, push its branch yourself.",
};

/**
 * Tells the person of each folder that can't be saved until they act, whether a keep after a turn
 * or a stop's readying found it: once for each folder and cause until the folder is saved
 * again (`StopMarks.unsaved`). A folder that is only safe beside other work isn't: its next edit
 * fails for the same save, which is no news.
 */
export const startUnsavedNotices = (deps: {
  readonly stops: Pick<StopMarks, "onUnsaved">;
  readonly store: Pick<ThreadStore["Service"], "getThread">;
  readonly hub: Pick<EventHubShape, "publish">;
}): Effect.Effect<void, never, Scope.Scope> =>
  Effect.gen(function* () {
    const heard = yield* Queue.unbounded<UnsavedFolder>();
    const off = deps.stops.onUnsaved((work) => Queue.offerUnsafe(heard, work));
    yield* Effect.addFinalizer(() => Effect.sync(off));
    yield* Queue.take(heard).pipe(
      Effect.flatMap(({ threadId, cwd, cause }) =>
        deps.store.getThread(threadId).pipe(
          Effect.flatMap((thread) =>
            deps.hub.publish({
              type: "notify",
              kind: "error",
              title: `${thread.title}: work on its machine isn't saved`,
              body: `${cwd}: ${WHAT_TO_DO[cause]}`,
              threadId,
            }),
          ),
          Effect.ignore,
        ),
      ),
      Effect.forever,
      Effect.forkScoped,
    );
  });

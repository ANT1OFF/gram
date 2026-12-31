import { effectiveCheckout, isLocalHost, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { WorkerHostsShape } from "../host/worker-host.ts";
import type { ThreadStore } from "../persistence/thread-store.ts";
import type { TurnHooksShape } from "./hooks.ts";
import { endCheckpointId, saveCheckpoints } from "./turn-files.ts";
import { makeTurnSaves, type TurnSaves } from "./turn-saves.ts";

/** The turn hooks, whose saves can be waited for and stopped (`TurnSaves`). */
export interface TurnsHere extends TurnHooksShape, Pick<TurnSaves, "settled" | "drop"> {}

/**
 * The turn hooks, with each checkout's checkpoint taken by the machine it is on: this machine's git
 * can't reach another's checkout, and a folder of the same name here isn't it. A thread's own
 * checkout here is the hooks' to save; its other repositories, and everything on another machine,
 * are saved through that machine's host (`saveCheckpoints`). A turn end on another machine still
 * asks for a git-state refresh, which reads the machine's checkout there.
 *
 * `onTurnEnd` returns once the save has begun, and neither hook waits long (`makeTurnSaves`).
 */
export const turnsHere = (
  hooks: TurnHooksShape,
  store: Pick<ThreadStore["Service"], "getThread">,
  workerHosts: Pick<WorkerHostsShape, "get">,
) => {
  const placeOf = (threadId: ThreadId) =>
    store.getThread(threadId).pipe(
      Effect.map((thread) => {
        const local = isLocalHost(effectiveCheckout(thread));
        const all = [thread.checkout, ...(thread.extraCheckouts ?? [])];
        return { local, through: local ? all.slice(1) : all };
      }),
      Effect.orElseSucceed(() => ({ local: true, through: [] })),
    );
  return Effect.map(makeTurnSaves, (saves): TurnsHere => {
    return {
      ...hooks,
      settled: saves.settled,
      drop: saves.drop,
      onTurnStart: (threadId, turnId, cwd) =>
        saves.start(threadId, (withinMs) =>
          Effect.gen(function* () {
            const { local, through } = yield* placeOf(threadId);
            const [saved] = yield* Effect.all(
              [
                saveCheckpoints(workerHosts, threadId, turnId, through, withinMs),
                local ? hooks.onTurnStart(threadId, turnId, cwd) : Effect.void,
              ],
              { concurrency: "unbounded" },
            );
            return saved;
          }),
        ),
      onTurnEnd: (threadId, turnId, cwd, reason, touchedRemote) =>
        Effect.gen(function* () {
          const { local, through } = yield* placeOf(threadId);
          const refresh = touchedRemote
            ? hooks.onRemoteCommand(threadId, cwd)
            : hooks.onFilesChanged(threadId, cwd);
          if (!local) yield* refresh;
          const begun = yield* saves.end(threadId, (withinMs) =>
            Effect.map(
              Effect.all(
                [
                  saveCheckpoints(
                    workerHosts,
                    threadId,
                    endCheckpointId(turnId),
                    through,
                    withinMs,
                  ),
                  local
                    ? hooks.onTurnEnd(threadId, turnId, cwd, reason, touchedRemote)
                    : Effect.void,
                ],
                { concurrency: "unbounded" },
              ),
              ([saved]) => saved,
            ),
          );
          if (local && !begun) yield* refresh;
        }),
    };
  });
};

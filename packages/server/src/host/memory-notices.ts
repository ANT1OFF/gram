import { fieldsOf, sessionHostOf, type HostId, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { EventHubShape } from "../events/event-hub.ts";
import { pausedFeatureOf } from "../orchestration/service/kit.ts";
import type { OrchestrationShape } from "../orchestration/service/shape.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";
import type { MachineMemoryKill } from "./memory-reports.ts";

const HOUR = 60 * 60_000;

/** Alert threads running commands on the affected machine without naming a suspected victim. */
export const makeMemoryNotices = ({
  hub,
  store,
  runtimes,
  orchestration,
}: {
  readonly hub: Pick<EventHubShape, "publish">;
  readonly store: Pick<ThreadStoreShape, "listThreads" | "getWorkspace">;
  readonly runtimes: Pick<ThreadRuntimesShape, "liveMessages" | "sendNotice">;
  readonly orchestration: Pick<OrchestrationShape, "addNote"> | undefined;
}) => {
  const firstSeen = new Map<ThreadId, { host: HostId; at: number; told: boolean }>();
  return ({ id, machine, count, at, fresh }: MachineMemoryKill) =>
    Effect.gen(function* () {
      let notified = false;
      for (const [threadId, seen] of firstSeen) {
        if (at - seen.at >= HOUR) firstSeen.delete(threadId);
      }
      for (const thread of yield* store.listThreads) {
        if (thread.parked || sessionHostOf(thread) !== id) continue;
        const messages = yield* runtimes.liveMessages(thread.id);
        const runningCommand = messages.some(({ parts }) =>
          parts.some(
            (part) =>
              "state" in part &&
              part.state === "input-available" &&
              "input" in part &&
              typeof fieldsOf(part.input).get("command") === "string",
          ),
        );
        if (!runningCommand) continue;
        const title = `The kernel killed ${count === 1 ? "one process" : `${count} processes`} on ${machine} under memory pressure.`;
        if (!notified) {
          yield* hub.publish({ type: "notify", kind: "info", title, threadId: thread.id });
          notified = true;
        }
        yield* runtimes
          .sendNotice(
            thread.id,
            "machine-memory",
            {
              text:
                title +
                " The machine reports a count and cannot identify the process. If your command " +
                "was cut off, check its output and side effects. Reduce its concurrency or ask for more " +
                "room with request_resources before rerunning a heavy step.",
            },
            { steer: "only" },
          )
          .pipe(Effect.ignore);
        if (
          !fresh ||
          orchestration === undefined ||
          thread.workspaceId === undefined ||
          thread.spawnedBy === undefined
        )
          continue;
        const seen = firstSeen.get(thread.id);
        if (seen?.host !== id) {
          firstSeen.set(thread.id, { host: id, at, told: false });
          continue;
        }
        if (seen.told) continue;
        const state = yield* store.getWorkspace(thread.workspaceId).pipe(Effect.option);
        if (
          Option.isNone(state) ||
          state.value.workspace.orchestratorThreadId !== thread.spawnedBy.threadId ||
          pausedFeatureOf(state.value, thread)
        )
          continue;
        yield* orchestration.addNote(
          thread.workspaceId,
          `Memory pressure killed processes on ${machine} again while ${thread.title} was running a command. The kernel counter cannot identify the victim.`,
          "memory pressure interrupted work on a worker machine",
        );
        seen.told = true;
      }
    });
};

import * as Effect from "effect/Effect";
import type { CodexRpc } from "./rpc.ts";
import type { CodexListener } from "./servers.ts";

/** Idle may precede turn/completed. Only recover a missing end from Codex's own finished turn. */
export const recoverIdleTurn = (
  rpc: CodexRpc,
  threadId: string,
  current: () => string | undefined,
  run: (effect: Effect.Effect<void>) => void,
  listener: CodexListener,
): CodexListener => {
  let pending: object | undefined;
  const check = (id: string, token: object) =>
    Effect.gen(function* () {
      yield* Effect.sleep("10 seconds");
      if (pending !== token || current() !== id) return;
      const result = yield* rpc
        .request("thread/turns/list", {
          threadId,
          limit: 1,
          sortDirection: "desc",
          itemsView: "notLoaded",
        })
        .pipe(Effect.result);
      if (pending !== token || current() !== id) return;
      pending = undefined;
      if (result._tag === "Failure") {
        yield* Effect.logWarning("Codex could not confirm the end of an idle turn");
        return;
      }
      const turn = result.success.data[0];
      if (
        turn?.id !== id ||
        typeof turn.completedAt !== "number" ||
        (turn.status !== "completed" && turn.status !== "failed" && turn.status !== "interrupted")
      )
        return;
      listener.message({ method: "turn/completed", params: { threadId, turn } });
    });
  return {
    message: (message) => {
      if (message.method === "thread/status/changed" && message.params.threadId === threadId) {
        const id = current();
        if (message.params.status.type !== "idle") pending = undefined;
        else if (id !== undefined && pending === undefined) {
          pending = {};
          run(check(id, pending));
        }
      } else if (message.method === "turn/started" || message.method === "turn/completed") {
        pending = undefined;
      }
      listener.message(message);
    },
    exit: (signal) => {
      pending = undefined;
      listener.exit(signal);
    },
  };
};

export const logCompactionEnd = (
  threadId: string | undefined,
  codexThreadId: string,
  turn: { readonly id: string; readonly status: string },
) =>
  Effect.logInfo("codex compaction").pipe(
    Effect.annotateLogs({
      threadId,
      codexThreadId,
      turnId: turn.id,
      phase: "turnCompleted",
      at: Date.now(),
      outcome: turn.status,
    }),
  );

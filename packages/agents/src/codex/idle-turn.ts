import * as Effect from "effect/Effect";
import type { CodexRpc } from "./rpc.ts";
import type { CodexListener } from "./servers.ts";

const ASK_AFTER = ["10 seconds", "20 seconds", "40 seconds", "80 seconds", "160 seconds"] as const;

/**
 * Idle may precede turn/completed. Only recover a missing end from Codex's own finished turn, and ask
 * again while it stays idle: one failed or early answer would leave the turn open for good.
 */
export const recoverIdleTurn = (
  rpc: CodexRpc,
  threadId: string,
  current: () => string | undefined,
  run: (effect: Effect.Effect<void>) => void,
  listener: CodexListener,
): CodexListener => {
  let pending: object | undefined;
  const finished = (id: string) =>
    rpc
      .request("thread/turns/list", {
        threadId,
        limit: 1,
        sortDirection: "desc",
        itemsView: "notLoaded",
      })
      .pipe(
        Effect.map(({ data: [turn] }) =>
          turn?.id === id &&
          typeof turn.completedAt === "number" &&
          (turn.status === "completed" || turn.status === "failed" || turn.status === "interrupted")
            ? turn
            : undefined,
        ),
        Effect.orElseSucceed(() => undefined),
      );
  const check = (id: string, token: object) =>
    Effect.gen(function* () {
      for (const wait of ASK_AFTER) {
        yield* Effect.sleep(wait);
        if (pending !== token || current() !== id) return;
        const turn = yield* finished(id);
        if (pending !== token || current() !== id) return;
        if (turn === undefined) continue;
        pending = undefined;
        listener.message({ method: "turn/completed", params: { threadId, turn } });
        return;
      }
      pending = undefined;
      yield* Effect.logWarning("Codex could not confirm the end of an idle turn");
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
    ...(listener.helper === undefined ? {} : { helper: listener.helper }),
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

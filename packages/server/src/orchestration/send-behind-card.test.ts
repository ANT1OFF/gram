// send_message to a worker whose turn waits on the user's card: only the user's own word passes a
// card, so the sender is told at once that its message waits there until the user answers.
import { describe, expect, it } from "@effect/vitest";
import type { RequestId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { makeWorld, openOrchestrator, spawn, waitStatus, withServer } from "./test-harness.ts";

describe("send_message behind an approval card", () => {
  it.effect("says the message waits on the user's card", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { session } = yield* openOrchestrator(world);
          const worker = yield* spawn(session, { feature: "move-worker", title: "Mover" });
          yield* worker.session.emit({
            type: "request",
            request: {
              kind: "approval",
              id: "req-tmp" as RequestId,
              toolName: "Bash",
              displayName: "Bash",
              input: { command: "rm -rf /tmp/scratch/node_modules" },
              suggestions: [],
            },
          });
          yield* waitStatus(worker.thread.id, "needsApproval");

          const sent = (yield* session.callTool("send_message", {
            threadId: worker.thread.id,
            text: "The council's findings are in the shared folder.",
          })) as { delivered: string; heldOnUsersCard?: string; note?: string };
          expect(sent.delivered).toBe("queued");
          expect(sent.heldOnUsersCard).toBe("approval");
          expect(sent.note).toContain("only once they answer");
        }),
      );
    }),
  );
});

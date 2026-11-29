// archive_thread and a worker's pending wake: an archived thread's wake is held and never fires,
// so archiving one that waits on a wake is refused, and forcing it says the wake is lost.
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { ThreadStore } from "../persistence/thread-store.ts";
import {
  completeTurn,
  makeWorld,
  openOrchestrator,
  spawn,
  stopSilently,
  withServer,
} from "./test-harness.ts";

describe("archive_thread with a pending wake", () => {
  it.effect("refuses without force, and with force names the wake it loses", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const { session } = yield* openOrchestrator(world);
          const worker = yield* spawn(session, { feature: "flaky-ci", title: "CI worker" });
          yield* worker.session.callTool("schedule_wake", {
            inMinutes: 30,
            note: "recheck the rerun",
          });
          // A worker with a wake set isn't asked to wrap up: its turn just ends.
          yield* completeTurn(worker.session);

          const refused = yield* session
            .callTool("archive_thread", { threadId: worker.thread.id })
            .pipe(Effect.flip);
          expect(refused.message).toContain("a wake pending");
          expect((yield* store.getThread(worker.thread.id)).parked).toBe(false);

          const forced = (yield* session.callTool("archive_thread", {
            threadId: worker.thread.id,
            force: true,
          })) as { archived: boolean; note?: string };
          expect(forced.archived).toBe(true);
          expect(forced.note).toContain("a wake pending, which won't fire while it is archived");
          expect((yield* store.getThread(worker.thread.id)).parked).toBe(true);
        }),
      );
    }),
  );

  it.effect("archives a worker with no wake as before, without a note", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { session } = yield* openOrchestrator(world);
          const worker = yield* spawn(session, { feature: "done-work", title: "Done worker" });
          yield* stopSilently(worker.session);
          const archived = (yield* session.callTool("archive_thread", {
            threadId: worker.thread.id,
          })) as Record<string, unknown>;
          expect(archived).toEqual({ threadId: worker.thread.id, archived: true });
        }),
      );
    }),
  );
});

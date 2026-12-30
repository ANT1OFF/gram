// Orchestration service: an archived worker whose session works again is not unseen.
import { describe, expect, it } from "@effect/vitest";
import type { OrchestrationDigest } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { hasGit } from "../git/test-repo.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { inServer, sessionsOf } from "./service-kit.ts";
import {
  completeTurn,
  openOrchestrator,
  settle,
  spawn,
  stopSilently,
  waitReal,
  waitSent,
} from "./test-harness.ts";

describe.skipIf(!hasGit)("orchestration service", () => {
  it.effect("lists an archived worker that runs again, and tells its orchestrator once", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const { thread, session } = yield* openOrchestrator(world);
        const worker = yield* spawn(session, { feature: "mail" });
        yield* stopSilently(worker.session);
        yield* TestClock.adjust("60 seconds");
        yield* waitSent(thread.id, 2);
        yield* completeTurn(session);
        yield* session.callTool("archive_thread", { threadId: worker.thread.id });
        yield* settle;
        const listed = Effect.map(session.callTool("list_workers", {}), (answer) =>
          (
            answer as { features: ReadonlyArray<{ workers: ReadonlyArray<object> }> }
          ).features.flatMap((feature) => feature.workers),
        );
        expect(yield* listed).toEqual([]);

        // Another thread's word opens it without bringing it back.
        const origin = { threadId: thread.id, title: thread.title, depth: 1 };
        yield* runtimes.send(worker.thread.id, { text: "Look once more.", origin });
        const again = yield* waitReal(
          "the worker's new session",
          sessionsOf(worker.thread.id).pipe(
            Effect.map((sessions) => sessions.slice(1).find((each) => each.sent.length === 1)),
          ),
        );
        yield* settle;
        expect(yield* listed).toMatchObject([
          { threadId: worker.thread.id, state: "archived", status: "running" },
        ]);
        yield* TestClock.adjust("60 seconds");
        yield* waitSent(thread.id, 3);
        const digest = session.sent[2]!.notice as OrchestrationDigest;
        expect(digest.reasons.join()).toContain("is archived, but at work: its session runs");
        expect(digest.changes).toMatchObject([
          { threadId: worker.thread.id, to: "archived", note: expect.stringContaining("at work") },
        ]);
        expect(session.sent[2]!.text).toContain("archived, but at work");
        yield* completeTurn(session);

        const question = { kind: "question", id: "q-1" as never, questions: [] } as const;
        yield* again.emit({ type: "request", request: question });
        yield* settle;
        expect(yield* listed).toMatchObject([
          { state: "archived", status: "needsInput", pendingRequests: [{ requestId: "q-1" }] },
        ]);
        yield* TestClock.adjust("60 seconds");
        yield* waitSent(thread.id, 4);
        const asked = session.sent[3]!.notice as OrchestrationDigest;
        expect(asked.reasons.join()).toContain("is archived, but at work: it waits on the user");
        expect(asked.changes).toMatchObject([{ note: expect.stringContaining("(question)") }]);
        yield* completeTurn(session);

        const [card] = yield* (yield* ThreadStore).listRequests(worker.thread.id);
        const answer = { kind: "question", answers: {} } as const;
        yield* runtimes.respond(worker.thread.id, question.id, answer, card?.shown);
        yield* completeTurn(again);
        yield* TestClock.adjust("60 seconds");
        yield* settle;
        expect(yield* listed).toEqual([]);
        expect(session.sent).toHaveLength(4);
      }),
    ),
  );
});

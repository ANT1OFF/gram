// A `done` report filed while a message from the user or the orchestrator still waits for the
// worker's agent: the orchestrator must not read it as plain done.
import { describe, expect, it } from "@effect/vitest";
import type { MessageId, OrchestrationDigest, ThreadId, WorkerLedgerEntry } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { hasGit } from "../git/test-repo.ts";
import type { FakeSession } from "../runtime/fake-agent.ts";
import { inLocalWorkerServer as inServer } from "./test-local-workers.ts";
import {
  completeTurn,
  openOrchestrator,
  settle,
  spawn,
  stopSilently,
  waitSent,
  waitStatus,
} from "./test-harness.ts";

const rowOf = (orchestrator: FakeSession, threadId: ThreadId) =>
  Effect.gen(function* () {
    const ledger = (yield* orchestrator.callTool("list_workers", { detail: true })) as {
      readonly features: ReadonlyArray<{ readonly workers: ReadonlyArray<WorkerLedgerEntry> }>;
    };
    return ledger.features
      .flatMap((feature) => feature.workers)
      .find((worker) => worker.threadId === threadId)!;
  });

const DONE = { state: "done", summary: "Parser shipped." } as const;

describe.skipIf(!hasGit)("a done report with a newer message unread", () => {
  it.effect("reads as done with a newer message unread until the worker reports again", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const { session } = yield* openOrchestrator(world);
        const orchestrator = session.options.threadId;
        const a = yield* spawn(session, { feature: "mail", title: "Mail" });
        yield* waitStatus(a.thread.id, "running");
        expect(
          yield* session.callTool("send_message", {
            threadId: a.thread.id,
            text: "Also handle the empty inbox.",
            mode: "queue",
          }),
        ).toMatchObject({ delivered: "queued" });
        yield* a.session.callTool("report", DONE);
        yield* settle;

        const row = yield* rowOf(session, a.thread.id);
        expect(row.state).not.toBe("done");
        expect(row.doneWithUnread).toBe(true);
        expect(row.lastReport).toMatchObject({ state: "done", unreadFrom: ["orchestrator"] });

        // The digest says so, in the row and on the report.
        yield* TestClock.adjust("60 seconds");
        const digest = (yield* waitSent(orchestrator, 2)).sent[1]!;
        expect(digest.text).toContain("done, with a newer message unread");
        const digestRow = (digest.notice as OrchestrationDigest).features
          .flatMap((feature) => feature.workers)
          .find((worker) => worker.threadId === a.thread.id);
        expect(digestRow?.doneWithUnread).toBe(true);
        yield* completeTurn(session);

        // The queued message goes next, as it would anyway; the worker reads it and reports again.
        yield* a.session.completeTurn();
        const worker = yield* waitSent(a.thread.id, 2);
        expect(worker.sent[1]!.text).toContain("Also handle the empty inbox.");
        yield* worker.callTool("report", { state: "done", summary: "Empty inbox handled too." });
        yield* settle;
        const after = yield* rowOf(session, a.thread.id);
        expect(after.state).toBe("done");
        expect(after.doneWithUnread).toBeUndefined();
        expect(after.lastReport?.unreadFrom).toBeUndefined();
      }),
    ),
  );

  it.effect("falls back to a silent stop when the worker ends the next turn without a report", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const { session } = yield* openOrchestrator(world);
        const orchestrator = session.options.threadId;
        const a = yield* spawn(session, { feature: "mail", title: "Mail" });
        yield* waitStatus(a.thread.id, "running");
        yield* session.callTool("send_message", {
          threadId: a.thread.id,
          text: "Also handle the empty inbox.",
          mode: "queue",
        });
        yield* a.session.callTool("report", DONE);
        yield* a.session.completeTurn();
        const worker = yield* waitSent(a.thread.id, 2);
        yield* TestClock.adjust("60 seconds");
        expect((yield* waitSent(orchestrator, 2)).sent[1]!.text).toContain(
          "done, with a newer message unread",
        );
        yield* completeTurn(session);
        // It read the message and stopped without a word: told as any silent stop, after its
        // one wrap-up turn.
        yield* stopSilently(worker);
        const row = yield* rowOf(session, a.thread.id);
        expect(row.state).toBe("working");
        expect(row.doneWithUnread).toBeUndefined();
        yield* TestClock.adjust("60 seconds");
        const digest = (yield* waitSent(orchestrator, 3)).sent[2]!.text;
        expect(digest).toContain("ended its turn without reporting");
        expect(digest).not.toContain("done, with a newer message unread");
      }),
    ),
  );

  it.effect("marks a steer the agent took after its last tool result, not one before it", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const { session } = yield* openOrchestrator(world);
        const a = yield* spawn(session, { feature: "mail", title: "Mail" });
        yield* waitStatus(a.thread.id, "running");
        expect(
          yield* session.callTool("send_message", {
            threadId: a.thread.id,
            text: "Use the other inbox.",
          }),
        ).toMatchObject({ delivered: "steered" });
        yield* a.session.callTool("report", DONE);
        yield* settle;
        expect((yield* rowOf(session, a.thread.id)).doneWithUnread).toBe(true);

        // A tool result since the steer: the agent's next request carried it.
        const messageId = "reply" as MessageId;
        yield* a.session.emit({ type: "chunk", messageId, chunk: { type: "start", messageId } });
        yield* a.session.emit({
          type: "chunk",
          messageId,
          chunk: {
            type: "tool-input-available",
            toolName: "Bash",
            toolCallId: "ls",
            input: { command: "ls" },
          },
        });
        yield* a.session.emit({
          type: "chunk",
          messageId,
          chunk: { type: "tool-output-available", toolCallId: "ls", output: "" },
        });
        yield* settle;
        yield* a.session.callTool("report", { state: "done", summary: "Moved inboxes." });
        yield* settle;
        const row = yield* rowOf(session, a.thread.id);
        expect(row.lastReport?.unreadFrom).toBeUndefined();
        expect(row.state).toBe("done");
        expect(row.doneWithUnread).toBeUndefined();
      }),
    ),
  );

  it.effect("leaves a done report with nothing waiting plain done", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const { session } = yield* openOrchestrator(world);
        const a = yield* spawn(session, { feature: "mail", title: "Mail" });
        yield* waitStatus(a.thread.id, "running");
        yield* a.session.callTool("report", DONE);
        yield* settle;
        const row = yield* rowOf(session, a.thread.id);
        expect(row.state).toBe("done");
        expect(row.doneWithUnread).toBeUndefined();
        expect(row.lastReport?.unreadFrom).toBeUndefined();
      }),
    ),
  );
});

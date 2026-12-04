import { describe, expect, it } from "@effect/vitest";
import type { OrchestratorLedger, RequestId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import { ThreadStore } from "../persistence/thread-store.ts";
import { PERSON_ONLY_REFUSAL } from "../runtime/server-approvals.ts";
import {
  makeWorld,
  openOrchestrator,
  settle,
  spawn,
  waitReal,
  waitSent,
  withServer,
} from "./test-harness.ts";

describe("a worker's agent form", () => {
  it.effect("is listed as a form, and the orchestrator can't answer it", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      return yield* withServer(
        world,
        Effect.gen(function* () {
          const opened = yield* openOrchestrator(world);
          const worker = yield* spawn(opened.session, { feature: "relay", title: "Relay" });
          yield* worker.session.emit({
            type: "request",
            request: {
              kind: "question",
              id: "req-f" as RequestId,
              personOnly: true,
              questions: [
                { question: "Which port?", header: "Port", options: [], multiSelect: false },
              ],
            },
          });
          const store = yield* ThreadStore;
          yield* waitReal(
            "the form's card",
            store.listRequests(worker.thread.id).pipe(Effect.map((all) => all.length === 1)),
          );
          yield* settle;

          const ledger = (yield* opened.session.callTool("list_workers", {})) as OrchestratorLedger;
          expect(ledger.features[0]!.workers[0]!.pendingRequests).toMatchObject([
            { kind: "form", requestId: "req-f" },
          ]);
          const refused = yield* opened.session
            .callTool("answer_worker", {
              threadId: worker.thread.id,
              requestId: "req-f",
              answer: "2525",
            })
            .pipe(Effect.flip);
          expect(refused.message).toContain(PERSON_ONLY_REFUSAL);
          expect(worker.session.responses).toEqual([]);
        }),
      );
    }),
  );

  it.effect("wakes the orchestrator only as the user's, after ten minutes, never offering it", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      return yield* withServer(
        world,
        Effect.gen(function* () {
          const { session, thread } = yield* openOrchestrator(world);
          const worker = yield* spawn(session, { feature: "relay", title: "Relay" });
          yield* worker.session.emit({
            type: "request",
            request: {
              kind: "question",
              id: "req-f" as RequestId,
              personOnly: true,
              questions: [
                { question: "Which port?", header: "Port", options: [], multiSelect: false },
              ],
            },
          });
          const store = yield* ThreadStore;
          yield* waitReal(
            "the form's card",
            store.listRequests(worker.thread.id).pipe(Effect.map((all) => all.length === 1)),
          );
          yield* settle;
          yield* TestClock.adjust("3 minutes");
          yield* settle;
          expect(session.sent).toHaveLength(1);
          yield* TestClock.adjust("8 minutes");
          yield* settle;
          yield* TestClock.adjust("60 seconds");
          yield* waitSent(thread.id, 2);
          expect(session.sent[1]?.text).toContain("'Relay' has waited 10 min on the user (form)");
          expect(session.sent[1]?.text).not.toContain("answer_worker can answer it");
        }),
      );
    }),
  );
});

import { describe, expect, it } from "@effect/vitest";
import type { OrchestratorLedger, RequestId } from "@gram/contracts";
import * as Effect from "effect/Effect";

import { ThreadStore } from "../persistence/thread-store.ts";
import { PERSON_ONLY_REFUSAL } from "../runtime/server-approvals.ts";
import {
  makeWorld,
  openOrchestrator,
  settle,
  spawn,
  waitReal,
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
});

// An orchestrator's lever on its own worker held at a usage limit: restart_session tries it once.
import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { LIMIT_RETRY_TEXT } from "../runtime/limit-wait.ts";
import {
  makeWorld,
  openOrchestrator,
  spawn,
  waitReal,
  withServer,
  type Server,
  type World,
} from "./test-harness.ts";

const inServer = <A, E>(body: (world: World) => Effect.Effect<A, E, Server | Scope.Scope>) =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    return yield* withServer(world, body(world));
  });

const orchestratorTool = (threadId: ThreadId, name: string) =>
  Effect.gen(function* () {
    const registry = yield* AppToolRegistry;
    const tool = registry
      .forThread(threadId, "orchestrator")
      .find((t) => t.descriptor.name === name);
    if (tool === undefined) return yield* Effect.die(new Error(`no tool ${name}`));
    return tool;
  });

describe("restart_session on a worker held at a usage limit", () => {
  it.effect(
    "restart_session on its own worker held at a usage limit tries the turn once now, and holds again if refused",
    () =>
      inServer((world) =>
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const fake = yield* FakeAgentControl;
          const { session, thread } = yield* openOrchestrator(world);
          const worker = yield* spawn(session, { feature: "mail-trigger" });
          const refusal = {
            type: "turnEnd",
            reason: "error",
            error: "You've hit your weekly limit · try again in 3 days",
            failure: { kind: "rateLimit", httpStatus: 429, retryable: true },
          } as const;
          yield* worker.session.emit(refusal, { type: "status", status: "idle" });
          const held = yield* waitReal(
            "the worker held at the limit",
            store
              .getThread(worker.thread.id)
              .pipe(Effect.map((t) => (t.limitWait?.kind === "limit" ? t.limitWait : undefined))),
          );
          expect(held.refused).toBeUndefined();
          const asks = orchestratorTool(thread.id, "restart_session").pipe(
            Effect.flatMap((tool) => tool.needsApproval!({ threadId: worker.thread.id })),
          );
          expect(yield* asks).toBe(false);
          expect(
            yield* session.callTool("restart_session", { threadId: worker.thread.id }),
          ).toMatchObject({ threadId: worker.thread.id, outcome: "resumed" });
          // It tries once, in a session of its own: a fresh process reads the login as it is now.
          const retried = yield* waitReal(
            "the worker's fresh session tries again",
            Effect.sync(() =>
              fake.sessions.find(
                (s) =>
                  s.options.threadId === worker.thread.id &&
                  s !== worker.session &&
                  s.sent.some((input) => input.text === LIMIT_RETRY_TEXT),
              ),
            ),
          );
          expect((yield* store.getThread(worker.thread.id)).limitWait).toBeUndefined();
          yield* retried.emit(
            { ...refusal, error: "You've hit your weekly limit · try again in 4 days" },
            { type: "status", status: "idle" },
          );
          const again = yield* waitReal(
            "the worker held again",
            store.getThread(worker.thread.id).pipe(Effect.map((t) => t.limitWait)),
          );
          expect(again).toMatchObject({ kind: "limit", since: held.since });
          expect(again.resetsAt).toBeGreaterThan(held.resetsAt!);
          expect(again.refused).toBeGreaterThanOrEqual(held.since);
          // The ledger says why it is held, since when, and that the try was refused.
          const ledger = yield* waitReal(
            "the ledger's held worker",
            session
              .callTool("list_workers", {})
              .pipe(
                Effect.map((listed) =>
                  JSON.stringify(listed).includes('"refused"') ? JSON.stringify(listed) : undefined,
                ),
              ),
          );
          expect(ledger).toContain(`"since":${held.since}`);
          expect(ledger).toContain(`"refused":${again.refused}`);
          // Asked again straight after a refusal, it doesn't try: no resume loop against the limit.
          expect(
            yield* session.callTool("restart_session", { threadId: worker.thread.id }),
          ).toMatchObject({ outcome: "held" });
          expect((yield* store.getThread(worker.thread.id)).limitWait).toMatchObject({
            refused: again.refused,
          });
          expect((yield* store.getThread(worker.thread.id)).limitWait?.cleared).toBeUndefined();
        }),
      ),
  );
});

// Memory updates on a server whose sessions run on machines: one that can't run there isn't started,
// a scheduled one starts no machine, and each says why and what to do.
import { describe, expect, it } from "@effect/vitest";
import { type AgentFailureKind, DEFAULT_CHARTER, HostId, type WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { ThreadStore } from "../persistence/thread-store.ts";
import type { FakeSession } from "../runtime/fake-agent.ts";
import {
  type DreamMachine,
  inDreams,
  reportSomething,
  startDream,
  waitDream,
} from "./dreams-service-kit.ts";
import { Dreams } from "./dreams.ts";
import { Orchestration } from "./service.ts";
import { openOrchestrator, settle, waitReal, type World } from "./test-harness.ts";

const BOX = HostId.make("m-synthetic-box");
const box = (): DreamMachine => ({ id: BOX, online: true, signIn: "signedIn" });

/** An orchestrator whose thread is on the machine. */
const onBox = (world: World) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const opened = yield* openOrchestrator(world);
    yield* store.updateThread(opened.thread.id, (thread) => ({
      ...thread,
      checkout: { ...thread.checkout, hostId: BOX },
    }));
    return opened;
  });

const failTurn = (session: FakeSession, kind: AgentFailureKind) =>
  session.emit(
    {
      type: "turnEnd",
      reason: "error",
      error: "Synthetic failure.",
      failure: { kind, retryable: false },
    },
    { type: "status", status: "idle" },
  );

const firstUpdate = (workspaceId: WorkspaceId) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    return yield* waitReal(
      "the update",
      store.listDreams(workspaceId).pipe(Effect.map((rows) => rows[0])),
    );
  });

describe("a memory update on a machine", () => {
  it.effect("says what to do when its sign-in was refused", () =>
    inDreams(
      (world) =>
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const { workspaceId } = yield* onBox(world);
          const { dream, session } = yield* startDream(workspaceId);
          yield* failTurn(session, "auth");
          const failed = yield* waitDream(dream.id, "failed");
          expect(failed.nextStep).toContain("signed in");
          yield* TestClock.adjust("1 hour");
          yield* settle;
          expect(yield* store.listDreams(workspaceId)).toHaveLength(1);
        }),
      { machine: box() },
    ),
  );

  it.effect("isn't started where Claude Code isn't signed in, and says so", () => {
    const machine = box();
    machine.signIn = "notSignedIn";
    return inDreams(
      (world) =>
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const dreams = yield* Dreams;
          const { workspaceId } = yield* onBox(world);
          yield* reportSomething(workspaceId, "Shipped.", { learned: "Synthetic lesson." });
          const refused = yield* dreams.start({ workspaceId, kind: "dream" }).pipe(Effect.flip);
          expect((refused as { message: string }).message).toContain(
            "Claude Code isn't signed in on synthetic box",
          );

          // The schedule holds it without counting it, and runs it once that is settled.
          const orchestration = yield* Orchestration;
          yield* orchestration.setCharter(workspaceId, {
            ...DEFAULT_CHARTER,
            ...(yield* store.getWorkspace(workspaceId)).charter,
            memoryUpdateEveryHours: 1,
            automaticDreamThreshold: 1,
          });
          yield* TestClock.adjust("2 hours");
          yield* settle;
          expect(yield* store.listDreams(workspaceId)).toEqual([]);
          machine.signIn = "signedIn";
          yield* TestClock.adjust("10 minutes");
          expect(yield* firstUpdate(workspaceId)).toMatchObject({ status: "running" });
        }),
      { machine },
    );
  });

  it.effect("waits on schedule while its machine is off, says so, and runs once it is on", () => {
    const machine = box();
    machine.online = false;
    return inDreams(
      (world) =>
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const dreams = yield* Dreams;
          const { workspaceId } = yield* onBox(world);
          yield* reportSomething(workspaceId, "Shipped.", { learned: "Synthetic lesson." });
          const orchestration = yield* Orchestration;
          yield* orchestration.setCharter(workspaceId, {
            ...DEFAULT_CHARTER,
            ...(yield* store.getWorkspace(workspaceId)).charter,
            memoryUpdateEveryHours: 1,
            automaticDreamThreshold: 1,
          });
          yield* TestClock.adjust("2 hours");
          yield* settle;
          expect(yield* store.listDreams(workspaceId)).toEqual([]);
          expect((yield* dreams.automaticStatus(workspaceId)).detail).toBe(
            "synthetic box, where the orchestrator runs, was off at the last check, and a scheduled update doesn't start it. It is checked again every 10 minutes.",
          );
          machine.online = true;
          yield* TestClock.adjust("10 minutes");
          expect(yield* firstUpdate(workspaceId)).toMatchObject({ kind: "dream" });
        }),
      { machine },
    );
  });

  it.effect("keeps on its thread that it starts no machine, whatever goes off meanwhile", () => {
    const machine = box();
    let looks = 0;
    // It goes off right after the last look before the start.
    machine.looked = () => {
      looks += 1;
      if (looks === 2) machine.online = false;
    };
    return inDreams(
      (world) =>
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const { workspaceId } = yield* onBox(world);
          yield* reportSomething(workspaceId, "Shipped.", { learned: "Synthetic lesson." });
          yield* (yield* Orchestration).setCharter(workspaceId, {
            ...DEFAULT_CHARTER,
            ...(yield* store.getWorkspace(workspaceId)).charter,
            memoryUpdateEveryHours: 1,
            automaticDreamThreshold: 1,
          });
          yield* TestClock.adjust("2 hours");
          const scheduled = yield* firstUpdate(workspaceId);
          expect(machine.online).toBe(false);
          expect(yield* store.getThread(scheduled.threadId!)).toMatchObject({
            role: "dream",
            startsNoMachine: true,
          });
          // One a person asks for waits for the machine, and may have it started.
          yield* (yield* Dreams).cancel(scheduled.id);
          machine.online = true;
          const { dream } = yield* startDream(workspaceId);
          expect(yield* store.getThread(dream.threadId!)).not.toHaveProperty("startsNoMachine");
        }),
      { machine },
    );
  });
});

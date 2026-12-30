import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_CHARTER,
  type AgentEvent,
  type IdleCompactKind,
  type UserInput,
  type WorkspaceId,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { ComposerPresence } from "../runtime/composer-presence.ts";
import { hasGit } from "../git/test-repo.ts";
import { FakeAgentControl, type FakeSession } from "../runtime/fake-agent.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { Orchestration } from "./service.ts";
import {
  completeTurn,
  GIT_HEAVY,
  makeWorld,
  openOrchestrator,
  outboxOf,
  settle,
  spawn,
  waitReal,
  withServer,
  type Server,
  type World,
} from "./test-harness.ts";

// Synthetic: the fake agent stands in for Claude Code with invented usage; no CLI or provider.
const inServer = <A, E>(body: (world: World) => Effect.Effect<A, E, Server | Scope.Scope>) =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    return yield* withServer(world, body(world));
  });

const MIN = 60_000;
const large = {
  type: "usage",
  tokens: { inputTokens: 4, outputTokens: 900, cacheReadTokens: 400_000, cacheWriteTokens: 3_000 },
  contextTokens: 403_004,
  cacheWrites: { fiveMinute: 0, oneHour: 3_000 },
} as AgentEvent;

const isIdleCompact = (input: UserInput) => input.notice?.kind === "idleCompact";

// The timer starts a delivery. A quiet event bus does not mean the runtime has sent it.
// Keep the test clock at the asserted minute while waiting for the agent to receive it.
const waitForCompact = (sent: () => ReadonlyArray<UserInput>) =>
  waitReal(
    "the idle compaction request",
    Effect.sync(() => sent().some(isIdleCompact)),
  );

/** The orchestrator after a large turn of its own, idle; and every input sent to it from then. */
const afterLargeTurn = (world: World) =>
  Effect.gen(function* () {
    const opened = yield* openOrchestrator(world);
    const runtimes = yield* ThreadRuntimes;
    const fake = yield* FakeAgentControl;
    yield* runtimes.send(opened.thread.id, { text: "plan the week" });
    const session = yield* waitReal(
      "the user's message",
      Effect.sync(() =>
        fake.sessions
          .filter((s) => s.options.threadId === opened.thread.id)
          .find((s) => s.sent.some((input) => input.text === "plan the week")),
      ),
    );
    yield* session.emit(large);
    yield* completeTurn(session);
    yield* settle;
    const sent = () =>
      fake.sessions.filter((s) => s.options.threadId === opened.thread.id).flatMap((s) => s.sent);
    return { ...opened, sent, fake };
  });

/**
 * Moves the clock in steps, letting the service and the runtime take each one. Five minutes a step:
 * the timer that matters is armed at the turn's end, long before, and each step settles.
 */
const pass = (ms: number) =>
  Effect.gen(function* () {
    for (let left = ms; left > 0; left -= 5 * MIN) {
      yield* TestClock.adjust(Math.min(5 * MIN, left));
      yield* settle;
    }
  });

describe("idle compaction in a workspace", () => {
  it.effect("compacts an idle orchestrator by default, before its cache expires", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const { thread, sent, fake, workspaceId } = yield* afterLargeTurn(world);
        yield* pass(54 * MIN);
        expect(sent().filter(isIdleCompact)).toEqual([]);
        yield* pass(2 * MIN);
        yield* waitForCompact(sent);
        expect(sent().filter(isIdleCompact)).toEqual([
          {
            text: "/compact",
            notice: { kind: "idleCompact", contextTokens: 403_004, workspaceId },
          },
        ]);
        // The agent compacts; the orchestrator is owed its boot context with the next digest.
        const session = fake.sessions.findLast((s) => s.options.threadId === thread.id)!;
        expect((yield* outboxOf(workspaceId)).booted).toBe(true);
        yield* session.emit({
          type: "chunk",
          messageId: "m-c",
          chunk: { type: "start", messageId: "m-c" },
        } as AgentEvent);
        yield* session.emit({
          type: "chunk",
          messageId: "m-c",
          chunk: {
            type: "data-compaction",
            id: "compaction:c",
            data: { trigger: "manual", preTokens: 403_004, postTokens: 30_000, at: 1 },
          },
        } as AgentEvent);
        yield* completeTurn(session);
        yield* settle;
        expect((yield* outboxOf(workspaceId)).booted).toBe(false);
        // Nothing to compact twice: the context is the summary now.
        yield* pass(70 * MIN);
        expect(sent().filter(isIdleCompact)).toHaveLength(1);
      }),
    ),
  );

  it.effect("never compacts while a window has a draft for the thread", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const { thread, sent } = yield* afterLargeTurn(world);
        const presence = yield* ComposerPresence;
        // The window reports its draft every 30 s, as the renderer does while it has one.
        // Nothing here starts a git process, so yielding lets the service take each step; one
        // settle after a step every ten minutes covers what would.
        for (let t = 0; t < 62 * MIN; t += MIN / 2) {
          yield* presence.drafts("window-1", [thread.id]);
          yield* TestClock.adjust(MIN / 2);
          for (let i = 0; i < 50; i++) yield* Effect.yieldNow;
          if (t % (10 * MIN) === 0) yield* settle;
        }
        yield* settle;
        expect(sent().filter(isIdleCompact)).toEqual([]);
      }),
    ),
  );

  it.effect("doesn't compact a workspace whose user turned it off", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const { sent, workspaceId } = yield* afterLargeTurn(world);
        const orchestration = yield* Orchestration;
        const state = (yield* orchestration.listWorkspaces).find(
          (each) => each.workspace.id === workspaceId,
        );
        yield* orchestration.setCharter(workspaceId, {
          ...(state?.charter ?? DEFAULT_CHARTER),
          idleAutoCompact: false,
        });
        yield* settle;
        yield* pass(62 * MIN);
        expect(sent().filter(isIdleCompact)).toEqual([]);
      }),
    ),
  );

  it.effect("a server stopped while it waited compacts when it is started again, once", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const { thread, workspaceId } = yield* withServer(
        world,
        Effect.gen(function* () {
          const opened = yield* afterLargeTurn(world);
          // Stopped twenty minutes in, without being asked first (a new version, a lost machine).
          yield* pass(20 * MIN);
          expect(opened.sent().filter(isIdleCompact)).toEqual([]);
          return opened;
        }),
      );
      // Started again (the scheduler's wake) after the compaction fell due.
      yield* TestClock.adjust(36 * MIN);
      yield* withServer(
        world,
        Effect.gen(function* () {
          const fake = yield* FakeAgentControl;
          const sent = () =>
            fake.sessions.filter((s) => s.options.threadId === thread.id).flatMap((s) => s.sent);
          yield* settle;
          yield* pass(MIN);
          yield* waitForCompact(sent);
          expect(sent().filter(isIdleCompact)).toEqual([
            {
              text: "/compact",
              notice: { kind: "idleCompact", contextTokens: 403_004, workspaceId },
            },
          ]);
          const session = fake.sessions.findLast((s) => s.options.threadId === thread.id)!;
          yield* completeTurn(session);
          yield* settle;
        }),
      );
      // Started once more before the cache would have expired: its last turn was the compaction.
      yield* TestClock.adjust(MIN);
      yield* withServer(
        world,
        Effect.gen(function* () {
          const fake = yield* FakeAgentControl;
          yield* settle;
          yield* pass(70 * MIN);
          const sent = fake.sessions
            .filter((s) => s.options.threadId === thread.id)
            .flatMap((s) => s.sent);
          expect(sent.filter(isIdleCompact)).toEqual([]);
        }),
      );
    }),
  );
});

/** The workspace's charter with `idleAutoCompactKinds` set as given, or left to the default. */
const coverKinds = (workspaceId: WorkspaceId, kinds: ReadonlyArray<IdleCompactKind> | undefined) =>
  Effect.gen(function* () {
    const orchestration = yield* Orchestration;
    const state = (yield* orchestration.listWorkspaces).find(
      (each) => each.workspace.id === workspaceId,
    );
    const { idleAutoCompactKinds: _, ...charter } = state?.charter ?? DEFAULT_CHARTER;
    yield* orchestration.setCharter(
      workspaceId,
      kinds === undefined ? charter : { ...charter, idleAutoCompactKinds: kinds },
    );
    yield* settle;
  });

/** A worker after a large turn that ends with `last` (a wake set, a report), idle from then. */
const workerAfterLargeTurn = (
  orchestrator: FakeSession,
  feature: string,
  last: (worker: FakeSession) => Effect.Effect<unknown, unknown>,
) =>
  Effect.gen(function* () {
    const fake = yield* FakeAgentControl;
    const worker = yield* spawn(orchestrator, { feature });
    yield* worker.session.emit(large);
    yield* last(worker.session);
    yield* completeTurn(worker.session);
    yield* settle;
    const sent = () =>
      fake.sessions.filter((s) => s.options.threadId === worker.thread.id).flatMap((s) => s.sent);
    return { ...worker, sent };
  });

const wakeIn = (inMinutes: number) => (worker: FakeSession) =>
  worker.callTool("schedule_wake", { inMinutes, note: "look at the checks again" });

describe.skipIf(!hasGit)("idle compaction of a worker", () => {
  it.effect(
    "compacts a worker that waits on a wake due after its cache expires, by default",
    () =>
      inServer((world) =>
        Effect.gen(function* () {
          const { session, workspaceId } = yield* openOrchestrator(world);
          const worker = yield* workerAfterLargeTurn(session, "waits", wakeIn(120));
          yield* pass(54 * MIN);
          expect(worker.sent().filter(isIdleCompact)).toEqual([]);
          yield* pass(2 * MIN);
          yield* waitForCompact(worker.sent);
          expect(worker.sent().filter(isIdleCompact)).toEqual([
            {
              text: "/compact",
              notice: { kind: "idleCompact", contextTokens: 403_004, workspaceId },
            },
          ]);
        }),
      ),
    GIT_HEAVY,
  );

  it.effect(
    "doesn't compact a worker with nothing armed to bring it back",
    () =>
      inServer((world) =>
        Effect.gen(function* () {
          const { session, workspaceId } = yield* openOrchestrator(world);
          yield* coverKinds(workspaceId, ["orchestrator", "worker"]);
          const worker = yield* workerAfterLargeTurn(session, "finished", (agent) =>
            agent.callTool("report", { state: "done", summary: "Merged." }),
          );
          yield* pass(62 * MIN);
          expect(worker.sent().filter(isIdleCompact)).toEqual([]);
        }),
      ),
    GIT_HEAVY,
  );

  it.effect(
    "doesn't compact a worker whose wake comes before its cache expires",
    () =>
      inServer((world) =>
        Effect.gen(function* () {
          const { session } = yield* openOrchestrator(world);
          const worker = yield* workerAfterLargeTurn(session, "soon", wakeIn(58));
          yield* pass(57 * MIN);
          expect(worker.sent().filter(isIdleCompact)).toEqual([]);
        }),
      ),
    GIT_HEAVY,
  );

  it.effect(
    "leaves a waiting worker alone where the workspace covers the orchestrator only",
    () =>
      inServer((world) =>
        Effect.gen(function* () {
          const { session, workspaceId } = yield* openOrchestrator(world);
          yield* coverKinds(workspaceId, ["orchestrator"]);
          const worker = yield* workerAfterLargeTurn(session, "opted-out", wakeIn(120));
          yield* pass(62 * MIN);
          expect(worker.sent().filter(isIdleCompact)).toEqual([]);
        }),
      ),
    GIT_HEAVY,
  );
});

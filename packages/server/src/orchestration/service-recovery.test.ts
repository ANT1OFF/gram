import { describe, expect, it } from "@effect/vitest";
import type { ServerEvent, ThreadId, WorkspaceId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { Timers } from "../embedding/timers.ts";
import { EventHub } from "../events/event-hub.ts";
import { hasGit } from "../git/test-repo.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl, type FakeSession } from "../runtime/fake-agent.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { Orchestration, RECOVERY_DELAYS } from "./service.ts";
import {
  collectEvents,
  completeTurn,
  makeWorld,
  openOrchestrator,
  outboxOf,
  type Server,
  settle,
  waitReal,
  waitSent,
  withServer,
  type World,
} from "./test-harness.ts";

interface Opened {
  readonly threadId: ThreadId;
  readonly workspaceId: WorkspaceId;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const UNAVAILABLE = "claude isn't on the PATH";
const delays = RECOVERY_DELAYS.map((delay) => Duration.toMillis(delay));

const isPaused = (workspaceId: WorkspaceId) =>
  Effect.gen(function* () {
    const { paused } = yield* (yield* ThreadStore).getWorkspace(workspaceId);
    return paused?.reason === "deliveryFailed";
  });
const waitPaused = (workspaceId: WorkspaceId) => waitReal("the pause", isPaused(workspaceId));
const waitLifted = (workspaceId: WorkspaceId) =>
  waitReal(
    "the pause to lift",
    Effect.map(isPaused(workspaceId), (paused) => !paused),
  );

/** A server whose orchestrator ran once and stopped, then `body` on the next, where it can't start. */
const stopped = <A, E>(
  body: (world: World, opened: Opened) => Effect.Effect<A, E, Server | Scope.Scope>,
) =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const opened = yield* withServer(
      world,
      Effect.map(openOrchestrator(world), ({ thread, workspaceId }) => ({
        threadId: thread.id,
        workspaceId,
      })),
    );
    return yield* withServer(
      world,
      Effect.gen(function* () {
        const fake = yield* FakeAgentControl;
        yield* fake.setUnavailable(UNAVAILABLE);
        yield* (yield* Orchestration).addNote(opened.workspaceId, "Memory was consolidated.");
        yield* TestClock.adjust("60 seconds");
        yield* waitPaused(opened.workspaceId);
        yield* settle;
        return yield* body(world, opened);
      }),
    ).pipe(Effect.map((result) => ({ world, opened, result })));
  });

const lookOf = (workspaceId: WorkspaceId) =>
  Effect.gen(function* () {
    const { recovery } = yield* outboxOf(workspaceId);
    return { looks: 0, ...recovery, dueIn: (recovery?.at ?? 0) - (yield* Clock.currentTimeMillis) };
  });

/** Waits until the orchestrator has failed again after look `looks`, and the next one is set. */
const failedAgain = (workspaceId: WorkspaceId, looks: number) =>
  Effect.gen(function* () {
    yield* settle;
    yield* TestClock.adjust(MINUTE);
    yield* waitReal(
      `look ${looks} to fail`,
      Effect.gen(function* () {
        const next = yield* lookOf(workspaceId);
        return next.looks === looks && next.dueIn > 0 && (yield* isPaused(workspaceId));
      }),
    );
    yield* settle;
  });

/** Lets `count` looks come due, one after the other, each of them failing. */
const failLooks = (workspaceId: WorkspaceId, count: number) =>
  Effect.gen(function* () {
    for (let done = 0; done < count; done++) {
      const { looks, dueIn } = yield* lookOf(workspaceId);
      yield* TestClock.adjust(dueIn);
      yield* failedAgain(workspaceId, looks + 1);
    }
  });

const failTurn = (session: FakeSession) =>
  Effect.gen(function* () {
    yield* session.emit({ type: "turnEnd", reason: "error", error: "API Error: 503" });
    yield* settle;
  });

const pausesSaid = (events: ReadonlyArray<ServerEvent>) =>
  events.filter((each) => each.type === "notify" && each.title.startsWith("Orchestration paused"));

const reached = ({ threadId, workspaceId }: Opened) =>
  Effect.gen(function* () {
    yield* waitLifted(workspaceId);
    yield* TestClock.adjust(MINUTE);
    const session = yield* waitSent(threadId, 1);
    yield* completeTurn(session);
    expect(yield* isPaused(workspaceId)).toBe(false);
    expect((yield* outboxOf(workspaceId)).recovery).toBeUndefined();
    return session;
  });

describe.skipIf(!hasGit)("an orchestrator that can't be reached", () => {
  it.effect(
    "is tried at growing waits the scheduler knows of, through restarts, and said once",
    () => {
      const asked: Array<{ readonly key: string; readonly wait: number }> = [];
      const { until } = Effect.runSync(Timers);
      const waits = (workspaceId: WorkspaceId) =>
        asked.filter(({ key }) => key === `recovery:${workspaceId}`).map(({ wait }) => wait);
      return Effect.gen(function* () {
        const { world, opened } = yield* stopped((_world, { workspaceId }) =>
          failLooks(workspaceId, 6),
        );
        const { workspaceId } = opened;
        expect(waits(workspaceId)).toEqual(delays.slice(0, 7));

        // The server sleeps through part of the wait, and the next one goes on from there.
        asked.length = 0;
        yield* TestClock.adjust(30 * MINUTE);
        yield* withServer(
          world,
          Effect.gen(function* () {
            const fake = yield* FakeAgentControl;
            const events = yield* collectEvents(["notify"]);
            yield* fake.setUnavailable(UNAVAILABLE);
            yield* failLooks(workspaceId, 4);
            const [left, ...after] = waits(workspaceId);
            expect(left).toBeLessThanOrEqual(delays[6]! - 30 * MINUTE);
            expect(left).toBeGreaterThan(delays[6]! - 33 * MINUTE);
            expect(after).toEqual([delays[7], delays[8], delays[8], delays[8]]);
            expect(pausesSaid(events)).toHaveLength(0);
            yield* fake.setUnavailable(undefined);
            yield* TestClock.adjust(delays[8]!);
            yield* reached(opened);
          }),
        );
      }).pipe(
        Effect.provideService(Timers, {
          until: (key, at) =>
            Effect.gen(function* () {
              asked.push({ key, wait: at - (yield* Clock.currentTimeMillis) });
              yield* until(key, at);
            }),
          keepRegistered: Effect.void,
        }),
      );
    },
    { timeout: 90_000 },
  );

  it.effect(
    "is tried again at once when a person writes to it",
    () =>
      stopped((_world, opened) =>
        Effect.gen(function* () {
          const fake = yield* FakeAgentControl;
          yield* failLooks(opened.workspaceId, 5);
          yield* fake.setUnavailable(undefined);
          yield* (yield* ThreadRuntimes).send(opened.threadId, { text: "Are you there?" });
          const session = yield* waitSent(opened.threadId, 1);
          expect(session.sent[0]?.text).toContain("Are you there?");
          yield* session.completeTurn();
          yield* waitLifted(opened.workspaceId);
          yield* TestClock.adjust(MINUTE);
          yield* waitSent(opened.threadId, 2);
          yield* completeTurn(session);
          expect((yield* outboxOf(opened.workspaceId)).recovery).toBeUndefined();
        }),
      ),
    { timeout: 90_000 },
  );

  it.effect(
    "is tried again at once when a gateway profile or its model changes",
    () =>
      stopped((_world, opened) =>
        Effect.gen(function* () {
          const { workspaceId, threadId } = opened;
          const fake = yield* FakeAgentControl;
          yield* failLooks(workspaceId, 5);
          yield* (yield* EventHub).publish({ type: "profiles.changed" });
          yield* failedAgain(workspaceId, 1);
          // Any other news of its thread leaves the wait alone.
          yield* (yield* ThreadStore).updateThread(threadId, (thread) => ({
            ...thread,
            title: "X",
          }));
          yield* settle;
          expect(yield* isPaused(workspaceId)).toBe(true);

          yield* fake.setUnavailable(undefined);
          const { model } = yield* (yield* ThreadStore).getThread(threadId);
          yield* (yield* ThreadRuntimes).setModel(threadId, { ...model, model: "another-model" });
          yield* reached(opened);
        }),
      ),
    { timeout: 90_000 },
  );

  it.effect(
    "isn't tried while it is archived, and is as soon as it is brought back",
    () =>
      stopped((_world, opened) =>
        Effect.gen(function* () {
          const { workspaceId, threadId } = opened;
          const runtimes = yield* ThreadRuntimes;
          const park = (parked: boolean) =>
            runtimes.updateThread(threadId, (thread) => ({ ...thread, parked }));
          yield* park(true);
          yield* TestClock.adjust("2 days");
          yield* settle;
          expect(yield* isPaused(workspaceId)).toBe(true);
          expect((yield* outboxOf(workspaceId)).recovery?.looks).toBe(0);
          yield* (yield* FakeAgentControl).setUnavailable(undefined);
          yield* park(false);
          yield* reached(opened);
        }),
      ),
    { timeout: 90_000 },
  );

  it.effect(
    "rests for a day when its agent can't run its model, unless a gateway profile changes",
    () =>
      stopped((_world, opened) =>
        Effect.gen(function* () {
          const { workspaceId, threadId } = opened;
          const at = yield* Clock.currentTimeMillis;
          yield* (yield* ThreadStore).updateThread(threadId, (thread) => ({
            ...thread,
            lastError: { kind: "modelUnavailable", retryable: false, text: "No such model.", at },
          }));
          yield* TestClock.adjust((yield* lookOf(workspaceId)).dueIn);
          yield* waitReal(
            "the day's rest",
            Effect.map(outboxOf(workspaceId), ({ recovery }) => recovery?.at === at + 24 * HOUR),
          );
          expect(yield* isPaused(workspaceId)).toBe(true);
          yield* (yield* FakeAgentControl).setUnavailable(undefined);
          yield* (yield* EventHub).publish({ type: "profiles.changed" });
          yield* reached(opened);
        }),
      ),
    { timeout: 90_000 },
  );

  it.effect(
    "is tried again when it starts but its turns fail, and said once",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const events = yield* collectEvents(["notify"]);
            const opened = yield* openOrchestrator(world);
            const { session, workspaceId, thread } = opened;
            yield* (yield* Orchestration).addNote(workspaceId, "Memory was consolidated.");
            for (const [sent, wait] of [
              [2, MINUTE],
              [3, MINUTE / 2],
              [4, 2 * MINUTE],
            ] as const) {
              yield* TestClock.adjust(wait);
              yield* waitSent(thread.id, sent);
              yield* failTurn(session);
            }
            yield* waitPaused(workspaceId);
            expect(yield* lookOf(workspaceId)).toMatchObject({ looks: 0, dueIn: MINUTE });

            // One failed turn is enough to know that a try came to nothing.
            yield* TestClock.adjust(MINUTE);
            yield* waitLifted(workspaceId);
            yield* TestClock.adjust(MINUTE);
            yield* waitSent(thread.id, 5);
            yield* failTurn(session);
            yield* failedAgain(workspaceId, 1);
            expect(pausesSaid(events)).toHaveLength(1);

            yield* TestClock.adjust((yield* lookOf(workspaceId)).dueIn);
            yield* waitLifted(workspaceId);
            yield* TestClock.adjust(MINUTE);
            yield* waitSent(thread.id, 6);
            yield* completeTurn(session);
            expect(yield* isPaused(workspaceId)).toBe(false);
            expect((yield* outboxOf(workspaceId)).recovery).toBeUndefined();
          }),
        );
      }),
    { timeout: 90_000 },
  );

  it.effect(
    "goes on with the same waits when it could not start and then its turns fail",
    () =>
      stopped((_world, opened) =>
        Effect.gen(function* () {
          const { workspaceId, threadId } = opened;
          const events = yield* collectEvents(["notify"]);
          yield* failLooks(workspaceId, 2);
          yield* (yield* FakeAgentControl).setUnavailable(undefined);
          yield* TestClock.adjust((yield* lookOf(workspaceId)).dueIn);
          yield* waitLifted(workspaceId);
          yield* TestClock.adjust(MINUTE);
          const session = yield* waitSent(threadId, 1);
          yield* failTurn(session);
          yield* waitPaused(workspaceId);
          expect(yield* lookOf(workspaceId)).toMatchObject({ looks: 3, dueIn: delays[3] });
          expect(pausesSaid(events)).toHaveLength(0);
        }),
      ),
    { timeout: 90_000 },
  );

  it.effect(
    "stays paused when a person pauses it during the wait, until they resume it",
    () =>
      stopped((_world, opened) =>
        Effect.gen(function* () {
          const { workspaceId } = opened;
          const orchestration = yield* Orchestration;
          const pausedFor = Effect.map(
            Effect.flatMap(ThreadStore, (store) => store.getWorkspace(workspaceId)),
            ({ paused }) => paused?.reason,
          );
          yield* failLooks(workspaceId, 2);
          yield* (yield* FakeAgentControl).setUnavailable(undefined);
          const { paused } = yield* orchestration.setPaused(workspaceId, true);
          expect(paused?.reason).toBe("user");
          expect((yield* outboxOf(workspaceId)).recovery).toBeUndefined();
          yield* TestClock.adjust("2 days");
          yield* settle;
          expect(yield* pausedFor).toBe("user");

          yield* orchestration.setPaused(workspaceId, false);
          yield* reached(opened);
        }),
      ),
    { timeout: 90_000 },
  );

  it.effect(
    "takes an approved pause by chat during the wait too",
    () =>
      stopped((_world, { workspaceId, threadId }) =>
        Effect.gen(function* () {
          const orchestration = yield* Orchestration;
          const at = yield* Clock.currentTimeMillis;
          const audit = {
            at,
            threadId,
            proposerRole: "chat",
            scope: "workspace",
            workspaceId,
            approvedBy: "user",
            approvedAt: at,
            changes: [],
            shown: [],
          } as const;
          const { state } = yield* orchestration.changePaused(workspaceId, true, audit);
          expect(state.paused?.reason).toBe("user");
          yield* TestClock.adjust("2 days");
          yield* settle;
          const after = yield* (yield* ThreadStore).getWorkspace(workspaceId);
          expect(after.paused?.reason).toBe("user");
          const again = yield* Effect.flip(orchestration.changePaused(workspaceId, true, audit));
          expect(again).toMatchObject({ _tag: "InvalidState" });
        }),
      ),
    { timeout: 90_000 },
  );

  it.effect.each([
    { hours: 23, looks: 3, said: 0 },
    { hours: 25, looks: 0, said: 1 },
  ])(
    "after $hours hours asleep in the middle of a try, has had $looks looks",
    ({ hours, looks, said }) =>
      Effect.gen(function* () {
        const { world, opened } = yield* stopped((_world, { workspaceId, threadId }) =>
          Effect.gen(function* () {
            yield* failLooks(workspaceId, 2);
            yield* (yield* FakeAgentControl).setUnavailable(undefined);
            yield* TestClock.adjust((yield* lookOf(workspaceId)).dueIn);
            yield* waitLifted(workspaceId);
            yield* TestClock.adjust(MINUTE);
            yield* waitSent(threadId, 1);
          }),
        );
        const { workspaceId } = opened;
        yield* TestClock.adjust(hours * HOUR);
        yield* withServer(
          world,
          Effect.gen(function* () {
            const events = yield* collectEvents(["notify"]);
            yield* (yield* FakeAgentControl).setUnavailable(UNAVAILABLE);
            yield* TestClock.adjust(MINUTE);
            yield* waitPaused(workspaceId);
            yield* settle;
            expect((yield* lookOf(workspaceId)).looks).toBe(looks);
            expect(pausesSaid(events)).toHaveLength(said);
          }),
        );
      }),
    { timeout: 90_000 },
  );
});

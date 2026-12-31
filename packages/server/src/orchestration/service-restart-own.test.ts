// Orchestration service: what a deployment with `GRAM_CONTINUE_CUT_TURNS=1` does at boot for the
// threads a restart cut off mid-turn, a worker's or not.
import { describe, expect, it } from "@effect/vitest";
import type { RequestId, ThreadId, TurnId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as nodePath from "node:path";
import type { ServerConfigShape } from "../config.ts";
import { EventSink } from "../embedding/event-sink.ts";
import { hasGit } from "../git/test-repo.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { continuationBudgetAt } from "../runtime/continuation-budget.ts";
import { MACHINE_RESTART_CONTINUATIONS } from "../runtime/machine-restart.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { Orchestration } from "./service.ts";
import { allSent, sentCount, sessionsOf } from "./service-kit.ts";
import {
  completeTurn,
  makeWorld,
  openOrchestrator,
  settleBoot,
  spawn,
  stopSilently,
  waitSent,
  withServer,
  type World,
} from "./test-harness.ts";

const ON: Partial<ServerConfigShape> = { continueCutTurns: true };
const CONTINUED = "Gram restarted while your turn was running";

/** Turns the hosted features on or off, and Resume workers on restart when `workers` says. */
const hosted = (enabled: boolean, workers?: boolean) =>
  Effect.gen(function* () {
    yield* (yield* ThreadStore).updateSettings((settings) => ({
      ...settings,
      hosting: { ...settings.hosting, enabled },
      ...(workers === undefined ? {} : { workspaces: { continueAfterRestart: workers } }),
    }));
  });

/** A thread of its own that answered once, its next turn open as the process dies. */
const cutThread = (world: World, title: string) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const thread = yield* runtimes.create({
      projectRoot: world.repo,
      title,
      checkout: { kind: "main", path: world.repo },
      input: { text: "Review the change." },
    });
    yield* completeTurn(yield* waitSent(thread.id, 1));
    yield* (yield* ThreadStore).startTurn(thread.id, `cut-${title}` as TurnId, 1);
    return thread.id;
  });

/** What the next server over `world` sent `threadId`, once it is `least` messages or more. */
const sentAfterRestart = (
  world: World,
  threadId: ThreadId,
  config: Partial<ServerConfigShape> = ON,
  least = 0,
) =>
  withServer(
    world,
    Effect.gen(function* () {
      yield* sentCount(threadId, least);
      yield* settleBoot(world);
      return yield* allSent(threadId);
    }),
    config,
  );

/** An orchestrator cut off mid-turn, its workspace paused or not. */
const cutLead = (world: World, paused: boolean) =>
  withServer(
    world,
    Effect.gen(function* () {
      yield* hosted(true);
      const { thread, workspaceId } = yield* openOrchestrator(world);
      if (paused) yield* (yield* Orchestration).setPaused(workspaceId, true);
      yield* (yield* ThreadStore).startTurn(thread.id, "cut-lead" as TurnId, 1);
      return thread.id;
    }),
  );

/** A worker cut off mid-turn, with Resume workers on restart as `workers` says. */
const cutWorker = (world: World, workers?: boolean, stopped = false) =>
  withServer(
    world,
    Effect.gen(function* () {
      yield* hosted(true, workers);
      const { session } = yield* openOrchestrator(world);
      const worker = yield* spawn(session, { feature: "mail", title: "Mail" });
      yield* stopSilently(worker.session);
      const store = yield* ThreadStore;
      yield* store.startTurn(worker.thread.id, "cut-worker" as TurnId, 1);
      if (stopped) yield* store.putWakeStop(worker.thread.id, "cut-worker" as TurnId);
      return worker.thread.id;
    }),
  );

describe.skipIf(!hasGit)("a deployment that continues cut turns", () => {
  it.effect("asks a thread of its own to go on in the same conversation, once", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const own = yield* withServer(
        world,
        hosted(true).pipe(Effect.andThen(cutThread(world, "a"))),
      );
      yield* withServer(
        world,
        Effect.gen(function* () {
          yield* settleBoot(world);
          const session = yield* waitSent(own, 1);
          expect(session.options.resumeId).toBeDefined();
          const text = session.sent[0]?.text ?? "";
          expect(text).toContain(CONTINUED);
          expect(text).toContain("don't do it twice");
          expect(text).toContain("If you can't tell whether it happened, don't repeat it");
          expect(text).toContain("Then continue where you left off.");
          yield* completeTurn(session);
        }),
        ON,
      );
      // Finished now, so the next start has nothing to ask of it.
      expect(yield* sentAfterRestart(world, own)).toEqual([]);
    }),
  );

  it.effect("leaves it for its people without the option, or with hosted features off", () =>
    Effect.gen(function* () {
      const plain = yield* makeWorld;
      const without = yield* withServer(
        plain,
        hosted(true).pipe(Effect.andThen(cutThread(plain, "a"))),
      );
      expect(yield* sentAfterRestart(plain, without, {})).toEqual([]);

      const unhosted = yield* makeWorld;
      const off = yield* withServer(
        unhosted,
        hosted(false).pipe(Effect.andThen(cutThread(unhosted, "a"))),
      );
      expect(yield* sentAfterRestart(unhosted, off)).toEqual([]);
    }),
  );

  it.effect("leaves one that is archived or done", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const left = yield* withServer(
        world,
        Effect.gen(function* () {
          yield* hosted(true);
          const runtimes = yield* ThreadRuntimes;
          const parked = yield* cutThread(world, "parked");
          yield* runtimes.updateThread(parked, (thread) => ({ ...thread, parked: true }));
          const done = yield* cutThread(world, "done");
          yield* runtimes.updateThread(done, (thread) => ({ ...thread, completedAt: 1 }));
          return [parked, done];
        }),
      );
      yield* withServer(
        world,
        Effect.gen(function* () {
          yield* settleBoot(world);
          for (const threadId of left) expect(yield* sessionsOf(threadId)).toEqual([]);
        }),
        ON,
      );
    }),
  );

  it.effect("leaves a turn its person had stopped, a thread's own or a worker's", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const own = yield* withServer(
        world,
        Effect.gen(function* () {
          yield* hosted(true);
          const threadId = yield* cutThread(world, "stopped");
          yield* (yield* ThreadStore).putWakeStop(threadId, "cut-stopped" as TurnId);
          return threadId;
        }),
      );
      expect(yield* sentAfterRestart(world, own)).toEqual([]);

      const led = yield* makeWorld;
      const worker = yield* cutWorker(led, undefined, true);
      expect(yield* sentAfterRestart(led, worker)).toEqual([]);
    }),
  );

  it.effect("leaves a worker whose orchestrator is gone", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const worker = yield* cutWorker(world);
      yield* withServer(
        world,
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const holder = (yield* store.getThread(worker)).spawnedBy!.threadId;
          yield* store.removeThread(holder);
          yield* store.startTurn(worker, "cut-again" as TurnId, 1);
        }),
      );
      expect(yield* sentAfterRestart(world, worker)).toEqual([]);
    }),
  );

  it.effect("has one that waited on a card go on and ask again", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const own = yield* withServer(
        world,
        Effect.gen(function* () {
          yield* hosted(true);
          const runtimes = yield* ThreadRuntimes;
          const asked = yield* cutThread(world, "asked");
          yield* (yield* ThreadStore).putRequest(
            asked,
            {
              kind: "approval",
              id: "req-cut" as RequestId,
              toolName: "Bash",
              displayName: "Bash",
              input: { command: "git push" },
              suggestions: [],
            },
            1,
          );
          // Gram stops as the app stops it, which leaves the card for the next start to read.
          yield* runtimes.shutdown;
          return asked;
        }),
      );
      yield* withServer(
        world,
        Effect.gen(function* () {
          expect((yield* ThreadRuntimes).cutAtBoot).toMatchObject([{ waitedOnUser: true }]);
          yield* sentCount(own, 1);
          yield* settleBoot(world);
          expect(yield* allSent(own)).toEqual([expect.stringContaining("it is gone: ask again")]);
        }),
        ON,
      );
    }),
  );

  it.effect("tells the event sink of a cut thread that nothing carries on, and no other", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const cut = yield* withServer(
        world,
        Effect.gen(function* () {
          yield* hosted(true);
          const left = yield* cutThread(world, "left");
          yield* (yield* ThreadRuntimes).updateThread(left, (thread) => ({
            ...thread,
            completedAt: 1,
          }));
          return { left, goesOn: yield* cutThread(world, "goesOn") };
        }),
      );
      const told: Array<unknown> = [];
      const cuts: Array<unknown> = [];
      world.onPublishOwn = (event) =>
        Effect.sync(() => {
          if (event.type === "turn.leftCut") told.push(event.threadId);
        });
      world.eventSink = {
        ...EventSink.off,
        turnsCut: (turns) =>
          Effect.sync(() => {
            cuts.push(...turns.map((turn) => [turn.threadId, turn.turnId, turn.startedAt]));
            return true;
          }),
      };
      expect(yield* sentAfterRestart(world, cut.goesOn, ON, 1)).toHaveLength(1);
      expect(told).toEqual([cut.left]);
      expect(new Set(cuts)).toEqual(
        new Set([
          [cut.left, "cut-left", 1],
          [cut.goesOn, "cut-goesOn", 1],
        ]),
      );

      // Without the option nothing goes on, so both are told of.
      const plain = yield* makeWorld;
      const left = yield* withServer(plain, cutThread(plain, "plain"));
      const toldThere: Array<unknown> = [];
      plain.onPublishOwn = (event) =>
        Effect.sync(() => event.type === "turn.leftCut" && toldThere.push(event.threadId));
      expect(yield* sentAfterRestart(plain, left, {})).toEqual([]);
      expect(toldThere).toEqual([left]);
    }),
  );

  it.effect("carries on no turn the event sink's receiver has not heard was cut", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const own = yield* withServer(
        world,
        hosted(true).pipe(Effect.andThen(cutThread(world, "unheard"))),
      );
      const left: Array<unknown> = [];
      world.onPublishOwn = (event) =>
        Effect.sync(() => event.type === "turn.leftCut" && left.push(event.threadId));
      world.eventSink = { ...EventSink.off, turnsCut: () => Effect.succeed(false) };
      expect(yield* sentAfterRestart(world, own)).toEqual([]);
      expect(left).toEqual([own]);
    }),
  );

  it.effect("stops after the budget of an hour, so a turn that crashes the server ends", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const own = yield* withServer(
        world,
        hosted(true).pipe(Effect.andThen(cutThread(world, "a"))),
      );
      const budget = continuationBudgetAt(nodePath.join(world.dir, "continuations.json"));
      budget.keep(
        own,
        Array.from({ length: MACHINE_RESTART_CONTINUATIONS }, () => 0),
      );
      expect(yield* sentAfterRestart(world, own)).toEqual([]);
    }),
  );

  it.effect("continues an orchestrator, unless its workspace is paused", () =>
    Effect.gen(function* () {
      const working = yield* makeWorld;
      const lead = yield* cutLead(working, false);
      expect(yield* sentAfterRestart(working, lead, ON, 1)).toEqual([
        expect.stringContaining(CONTINUED),
      ]);

      const held = yield* makeWorld;
      const pausedLead = yield* cutLead(held, true);
      expect(yield* sentAfterRestart(held, pausedLead)).toEqual([]);
    }),
  );

  it.effect("continues workers too, unless Resume workers on restart was turned off", () =>
    Effect.gen(function* () {
      const follows = yield* makeWorld;
      const worker = yield* cutWorker(follows);
      // The workers' own note, once: not this one's as well.
      expect(yield* sentAfterRestart(follows, worker, ON, 1)).toEqual([
        expect.stringContaining("after checking your worktree, git history and GitHub"),
      ]);

      const chosen = yield* makeWorld;
      const off = yield* cutWorker(chosen, false);
      expect(yield* sentAfterRestart(chosen, off)).toEqual([]);
    }),
  );

  it.effect("leaves a worker that still waits on a card for the person's answer", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const worker = yield* cutWorker(world);
      yield* withServer(
        world,
        Effect.gen(function* () {
          yield* (yield* ThreadStore).putRequest(
            worker,
            {
              kind: "approval",
              id: "card-1" as RequestId,
              toolName: "Bash",
              displayName: "Bash",
              input: { command: "ls" },
              suggestions: [],
              shown: "s-1",
              outlives: "anyone",
            },
            1,
          );
          yield* (yield* ThreadRuntimes).shutdown;
        }),
      );
      const sinkOn: Partial<ServerConfigShape> = {
        ...ON,
        eventSink: { url: "http://127.0.0.1:9/", token: "t" },
      };
      yield* withServer(
        world,
        Effect.gen(function* () {
          yield* settleBoot(world);
          expect(yield* allSent(worker)).toEqual([]);
          expect(yield* (yield* ThreadStore).listRequests(worker)).toHaveLength(1);
        }),
        sinkOn,
      );
    }),
  );
});

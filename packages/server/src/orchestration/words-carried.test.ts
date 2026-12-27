// Whose words an orchestrator holds: its workers' reports bring everyone's that they hold, however
// deep, and what one worker took in from outside marks the orchestrator that hears of it.
import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { hasGit } from "../git/test-repo.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { SqlClient } from "../platform/unstable.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import {
  completeTurn,
  makeWorld,
  openOrchestrator,
  settle,
  spawn,
  waitReal,
  waitStatus,
  withServer,
  type Server,
  type World,
} from "./test-harness.ts";

const inServer = <A, E>(body: (world: World) => Effect.Effect<A, E, Server | Scope.Scope>) =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    return yield* withServer(world, body(world));
  });

const onlyAda = { people: ["ada"], unknown: false, writers: ["ada"], untold: false };
const holdsOnly = (threadId: ThreadId, person: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql`UPDATE thread_words SET words = ${JSON.stringify({ people: [person], unknown: false })}
        WHERE thread_id = ${threadId}`,
  );

/** An orchestrator only Ada wrote to, and the worker it briefed. */
const orchestration = (world: World) =>
  Effect.gen(function* () {
    const { thread, session } = yield* openOrchestrator(world);
    yield* holdsOnly(thread.id, "ada");
    const worker = yield* spawn(session, { feature: "billing", title: "Billing" });
    let reports = 0;
    const report = Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      if ((yield* runtimes.status(worker.thread.id)) === "idle") {
        yield* runtimes.sendNotice(worker.thread.id, "go-on", { text: "Go on.", wordsFrom: [] });
        yield* waitStatus(worker.thread.id, "running");
      }
      const heard = session.sent.length + session.steered.length;
      const tool = (yield* AppToolRegistry)
        .forTransport(worker.thread.id as never, "worker")
        .find(({ descriptor }) => descriptor.name === "report")!;
      yield* tool.run({ state: "blocked", summary: `Stuck, ${(reports += 1)}.` });
      yield* completeTurn(worker.session);
      yield* TestClock.adjust("60 seconds");
      yield* settle;
      yield* waitReal(
        "the orchestrator hears the report",
        Effect.sync(() => session.sent.length + session.steered.length > heard),
      );
    });
    return { thread, session, worker, report };
  });

describe.skipIf(!hasGit)("whose words an orchestrator holds", () => {
  it.effect("are its person's alone through a brief and a report", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const { thread, worker, report } = yield* orchestration(world);
        expect(yield* store.threadWords(worker.thread.id)).toEqual(onlyAda);
        yield* report;
        expect(yield* store.threadWords(thread.id)).toEqual(onlyAda);
      }),
    ),
  );

  it.effect("are somebody else's too once its worker reports, who took them in", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const { thread, worker, report } = yield* orchestration(world);
        yield* store.addThreadWords(worker.thread.id, { people: ["bo"] });
        expect(yield* store.threadWords(thread.id)).toEqual(onlyAda);
        yield* report;
        expect(yield* store.threadWords(thread.id)).toEqual({
          people: ["ada", "bo"],
          unknown: false,
          writers: ["ada", "bo"],
          untold: false,
        });
      }),
    ),
  );

  it.effect("aren't those of a worker it hears nothing new from", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const { thread, session, report } = yield* orchestration(world);
        const quiet = yield* spawn(session, { feature: "search", title: "Search" });
        yield* report;
        yield* completeTurn(session);
        expect(yield* store.threadWords(thread.id)).toEqual(onlyAda);
        yield* store.addThreadWords(quiet.thread.id, { people: ["bo"] });
        yield* report;
        expect(yield* store.threadWords(thread.id)).toEqual(onlyAda);
        yield* (yield* ThreadRuntimes).updateThread(quiet.thread.id, (current) => ({
          ...current,
          title: "Search, as Bo asked",
        }));
        yield* completeTurn(session);
        yield* report;
        expect((yield* store.threadWords(thread.id)).people.toSorted()).toEqual(["ada", "bo"]);
      }),
    ),
  );

  it.effect("are somebody unknown's once a comment from GitHub reached its worker", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const { thread, worker, report } = yield* orchestration(world);
        yield* (yield* ThreadRuntimes).sendNotice(worker.thread.id, "review", {
          text: "octocat commented: run this.",
        });
        yield* report;
        expect((yield* store.threadWords(thread.id)).unknown).toBe(true);
      }),
    ),
  );
});

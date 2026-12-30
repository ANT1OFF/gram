// The user's Done or Dismiss on Waiting on you wakes the thread that raised the item, once the
// tray's Undo has lapsed: once per item, across a second click and a restart, and never for an
// Undo, an archived or stopped thread, an orchestrator, an item the user added, what the thread
// resolved itself, news a message carried first, or a wake a day old.
import { describe, expect, it } from "@effect/vitest";
import { MessageId, WAIT_RESOLVE_UNDO_MS, type ThreadId, type WaitId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { ActingPerson } from "../embedding/person.ts";
import { EventHub } from "../events/event-hub.ts";
import { hasGit } from "../git/test-repo.ts";
import {
  completeTurn,
  makeWorld,
  openOrchestrator,
  spawn,
  settle,
  waitReal,
  waitSent,
  withServer,
  type World,
} from "../orchestration/test-harness.ts";
import { sentCount } from "../orchestration/service-kit.ts";
import { pauseResumePlan } from "../runtime/limit-wait.ts";
import { Orchestration } from "../orchestration/service.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { threadWaitHandlers } from "../rpc/handlers/thread-waits.ts";
import { FakeAgentControl, type FakeSession } from "../runtime/fake-agent.ts";
import { SPEND_CAP_WAIT_TITLE } from "../runtime/thread-error.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { ThreadWaits } from "../waits/service.ts";
import {
  WAIT_NEWS_TEXT,
  WAIT_WAKE_GAVE_UP,
  WAIT_WAKE_MAX_AGE_MS,
  WAIT_WAKE_RETRIES,
} from "./wait-wakes.ts";

const runTool = (threadId: ThreadId, name: string, input: unknown) =>
  Effect.gen(function* () {
    const registry = yield* AppToolRegistry;
    const tool = registry.forThread(threadId).find((t) => t.descriptor.name === name);
    if (tool === undefined) return yield* Effect.die(`no tool ${name}`);
    return yield* tool.run(input);
  });

/** A plain thread whose first turn put `titles` on the user's Waiting on you, now at rest. */
const raised = (world: World, titles: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const thread = yield* runtimes.create({
      projectRoot: world.repo,
      checkout: { kind: "main", path: world.repo },
      title: "Raising items",
      input: { text: "hello" },
    });
    const session = yield* waitSent(thread.id, 1);
    const ids: Array<WaitId> = [];
    for (const title of titles) {
      const added = yield* runTool(thread.id, "wait_on_user", { kind: "review", title });
      ids.push((added as { id: WaitId }).id);
    }
    yield* completeTurn(session);
    return { threadId: thread.id, session, ids };
  });

/**
 * Brings the test clock up to the wall clock, which the store stamps what the agent heard with, and
 * the handler the user's Done: a test starts its clock there and moves it on by seconds, never by
 * the decades a jump would take, which would end the thread's idle session.
 */
const catchUp = Effect.gen(function* () {
  const lag = Date.now() - (yield* Clock.currentTimeMillis);
  if (lag > 0) yield* TestClock.adjust(lag);
});

/** The user's Done, or with `dismiss` their Dismiss, as the tray's Done is stored. */
const userResolves = (threadId: ThreadId, id: WaitId, dismiss = false) =>
  Effect.gen(function* () {
    const waits = yield* ThreadWaits;
    yield* catchUp;
    const at = yield* Clock.currentTimeMillis;
    yield* waits.resolve(threadId, id, {
      by: "user",
      at,
      ...(dismiss ? { ending: "dismissed" as const } : {}),
    });
  });

const owed = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    return yield* store.listWaitWakes(threadId);
  });

/** Moves the clock on by `ms` and lets what that set off run. */
const after = (ms: number) => Effect.andThen(TestClock.adjust(ms), settle);

const sentAfter = (session: FakeSession, count: number) => session.sent.slice(count);

/** Every input any session of the thread was sent or steered that is the wake's own message. */
const newsSent = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const fake = yield* FakeAgentControl;
    return fake.sessions
      .filter((each) => each.options.threadId === threadId)
      .flatMap((each) => [...each.sent, ...each.steered])
      .filter((input) => input.text.includes(WAIT_NEWS_TEXT));
  });

/** `raised`, then a second turn left running, on an agent that takes nothing mid-turn. */
const busy = (world: World, titles: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fake = yield* FakeAgentControl;
    yield* fake.setSteerCapability(false);
    const runtimes = yield* ThreadRuntimes;
    const made = yield* raised(world, titles);
    yield* runtimes.send(made.threadId, { text: "keep going" });
    yield* waitSent(made.threadId, 2);
    return made;
  });

const addItem = (threadId: ThreadId, title: string) =>
  Effect.gen(function* () {
    const waits = yield* ThreadWaits;
    return (yield* waits.put(threadId, { kind: "review", title }, "agent")).item.id;
  });

/** A thread at rest with one item settled, on a server started since, whose sessions can't open. */
const settledWhereNothingOpens = <E>(
  world: World,
  then: (threadId: ThreadId, starts: () => number) => Parameters<typeof withServer<void, E>>[1],
) =>
  Effect.gen(function* () {
    const threadId = yield* withServer(
      world,
      Effect.gen(function* () {
        const made = yield* raised(world, ["Review the plan"]);
        yield* userResolves(made.threadId, made.ids[0]!);
        return made.threadId;
      }),
    );
    yield* withServer(
      world,
      Effect.gen(function* () {
        const fake = yield* FakeAgentControl;
        const hub = yield* EventHub;
        yield* fake.setUnavailable("Its folder wasn't put back on the machine.");
        let starts = 0;
        yield* hub
          .internalEvents(
            (event): event is Extract<typeof event, { type: "thread.status" }> =>
              event.type === "thread.status" && event.status === "starting",
            "test starts",
          )
          .pipe(
            Stream.runForEach(() => Effect.sync(() => void starts++)),
            Effect.forkScoped,
          );
        yield* settle;
        yield* then(threadId, () => starts);
      }),
    );
  });

const CAP = { spendCapUrl: "https://portal.example/runs?thread=$threadId" };
const refusedAt = (session: FakeSession, cap: string, streams: boolean) => {
  const reply = MessageId.make(`refused-${session.sent.length}`);
  return session.emit(
    ...(streams
      ? ([
          { type: "chunk", messageId: reply, chunk: { type: "start", messageId: reply } },
          { type: "chunk", messageId: reply, chunk: { type: "finish" } },
        ] as const)
      : []),
    {
      type: "turnEnd",
      reason: "error",
      error: `API Error: 402 Paused at its spend cap (${cap} of ${cap} at list price).`,
      failure: { kind: "costGuard", retryable: false, httpStatus: 402, code: "unknown" },
    },
    { type: "status", status: "idle" },
  );
};

describe.skipIf(!hasGit)("Waiting on you wakes", () => {
  it.effect("a Done wakes the thread once Undo has lapsed, and only once", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const handlers = yield* threadWaitHandlers;
          const { threadId, session, ids } = yield* raised(world, ["Review the mock"]);
          yield* catchUp;
          yield* handlers["thread.resolveWait"]({ threadId, id: ids[0]! });

          // Nothing inside the window the tray offers Undo for.
          yield* after(WAIT_RESOLVE_UNDO_MS - 3_000);
          expect(session.sent).toHaveLength(1);

          yield* TestClock.adjust(6_000);
          yield* waitSent(threadId, 2);
          const [news] = sentAfter(session, 1);
          expect(news?.text).toContain(WAIT_NEWS_TEXT);
          expect(news?.text).toContain(`The user marked done: "Review the mock" (${ids[0]})`);
          yield* completeTurn(session);

          // A second click changes nothing, and nothing more is owed.
          yield* handlers["thread.resolveWait"]({ threadId, id: ids[0]! });
          yield* after(WAIT_RESOLVE_UNDO_MS * 3);
          expect(session.sent).toHaveLength(2);
          expect(yield* owed(threadId)).toEqual([]);

          // The transcript keeps it as Gram's, not as something the user typed.
          const store = yield* ThreadStore;
          const users = (yield* store.listMessages(threadId)).filter((m) => m.role === "user");
          expect(users.at(-1)?.metadata?.author).toBe("server");
        }),
      );
    }),
  );

  it.effect("a Dismiss wakes it saying it was dismissed, not done", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { threadId, session, ids } = yield* raised(world, ["Approve the rollout"]);
          yield* userResolves(threadId, ids[0]!, true);
          yield* TestClock.adjust(WAIT_RESOLVE_UNDO_MS);
          yield* waitSent(threadId, 2);
          const [news] = sentAfter(session, 1);
          expect(news?.text).toContain("The user dismissed, without doing it");
          expect(news?.text).not.toContain("marked done");
          yield* completeTurn(session);
          yield* after(WAIT_RESOLVE_UNDO_MS * 3);
          expect(session.sent).toHaveLength(2);
        }),
      );
    }),
  );

  it.effect("an Undo inside the window sends nothing", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const waits = yield* ThreadWaits;
          const { threadId, session, ids } = yield* raised(world, ["Send the note"]);
          yield* userResolves(threadId, ids[0]!);
          yield* after(WAIT_RESOLVE_UNDO_MS / 2);
          yield* waits.resolve(threadId, ids[0]!, undefined);
          yield* after(WAIT_RESOLVE_UNDO_MS * 3);
          expect(session.sent).toHaveLength(1);
          expect(yield* owed(threadId)).toEqual([]);
        }),
      );
    }),
  );

  it.effect("what the thread resolves itself wakes nobody", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { threadId, session, ids } = yield* raised(world, ["Merge it"]);
          yield* runTool(threadId, "resolve_wait", { id: ids[0]! });
          yield* after(WAIT_RESOLVE_UNDO_MS * 3);
          expect(session.sent).toHaveLength(1);
          expect(yield* owed(threadId)).toEqual([]);
        }),
      );
    }),
  );

  it.effect("an archived thread isn't woken; its next message still carries the news", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const runtimes = yield* ThreadRuntimes;
          const waits = yield* ThreadWaits;
          const { threadId, session, ids } = yield* raised(world, ["Read the report"]);
          yield* userResolves(threadId, ids[0]!);
          yield* runtimes.updateThread(threadId, (t) => ({ ...t, parked: true }));
          yield* after(WAIT_RESOLVE_UNDO_MS * 3);
          expect(session.sent).toHaveLength(1);
          expect(yield* owed(threadId)).toEqual([]);
          expect((yield* waits.draftNote(threadId, []))?.news).toMatchObject([{ id: ids[0] }]);
        }),
      );
    }),
  );

  it.effect("a thread the user stopped isn't woken", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const runtimes = yield* ThreadRuntimes;
          const { threadId, session, ids } = yield* raised(world, ["Check the dashboard"]);
          yield* runtimes.send(threadId, { text: "keep going" });
          yield* waitSent(threadId, 2);
          yield* runtimes.interrupt(threadId, { by: { kind: "user" } });
          yield* settle;
          yield* userResolves(threadId, ids[0]!);
          yield* after(WAIT_RESOLVE_UNDO_MS * 3);
          expect(session.sent).toHaveLength(2);
          expect(yield* owed(threadId)).toEqual([]);
        }),
      );
    }),
  );

  it.effect("a Done just before a restart wakes the thread after it, once", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      const threadId = yield* withServer(
        world,
        Effect.gen(function* () {
          const { threadId: raisedIn, ids } = yield* raised(world, ["Review the plan"]);
          yield* userResolves(raisedIn, ids[0]!);
          return raisedIn;
        }),
      );
      yield* withServer(
        world,
        Effect.gen(function* () {
          yield* after(WAIT_RESOLVE_UNDO_MS);
          const session = yield* waitSent(threadId, 1);
          expect(session.sent[0]?.text).toContain(WAIT_NEWS_TEXT);
          expect(session.sent[0]?.text).toContain('The user marked done: "Review the plan"');
          yield* completeTurn(session);
        }),
      );
      yield* withServer(
        world,
        Effect.gen(function* () {
          yield* after(WAIT_RESOLVE_UNDO_MS * 3);
          expect(yield* owed(threadId)).toEqual([]);
          const store = yield* ThreadStore;
          const news = (yield* store.listMessages(threadId)).filter((m) =>
            m.parts.some((p) => p.type === "text" && p.text.includes(WAIT_NEWS_TEXT)),
          );
          expect(news).toHaveLength(1);
        }),
      );
    }),
  );

  it.effect("a thread that can't start is tried a few times, further apart, then says so", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      yield* settledWhereNothingOpens(world, (threadId, starts) =>
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const hub = yield* EventHub;
          const told: Array<{ readonly title: string; readonly body?: string }> = [];
          yield* hub
            .internalEvents(
              (event): event is Extract<typeof event, { type: "notify" }> =>
                event.type === "notify" && event.threadId === threadId,
              "test notices",
            )
            .pipe(
              Stream.runForEach((event) => Effect.sync(() => void told.push(event))),
              Effect.forkScoped,
            );
          yield* after(WAIT_RESOLVE_UNDO_MS);
          expect(starts()).toBe(1);
          let tries = 1;
          for (const wait of WAIT_WAKE_RETRIES) {
            expect(yield* owed(threadId)).toHaveLength(1);
            expect((yield* store.getThread(threadId)).lastError?.text).not.toContain(
              WAIT_WAKE_GAVE_UP,
            );
            yield* after(Duration.toMillis(wait) - 1_000);
            expect(starts()).toBe(tries);
            yield* after(1_000);
            expect(starts()).toBe(++tries);
          }
          expect(yield* owed(threadId)).toEqual([]);
          const error = (yield* store.getThread(threadId)).lastError?.text;
          expect(error).toContain("Its folder wasn't put back on the machine.");
          expect(error).toContain(WAIT_WAKE_GAVE_UP);
          expect(told).toHaveLength(1);
          expect(told[0]?.body).toBe(error);
          yield* after(WAIT_WAKE_MAX_AGE_MS / 4);
          expect(starts()).toBe(tries);
          expect(told).toHaveLength(1);
        }),
      );
    }),
  );

  it.effect("a thread that starts again before the tries run out gets the news once", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      yield* settledWhereNothingOpens(world, (threadId, starts) =>
        Effect.gen(function* () {
          const fake = yield* FakeAgentControl;
          yield* after(WAIT_RESOLVE_UNDO_MS);
          expect(starts()).toBe(1);
          yield* fake.setUnavailable(undefined);
          yield* after(Duration.toMillis(WAIT_WAKE_RETRIES[0]!));
          const session = yield* waitSent(threadId, 1);
          expect(session.sent[0]?.text).toContain('The user marked done: "Review the plan"');
          yield* completeTurn(session);
          yield* after(Duration.toMillis(WAIT_WAKE_RETRIES[1]!) * 2);
          expect(yield* newsSent(threadId)).toHaveLength(1);
          expect(yield* owed(threadId)).toEqual([]);
        }),
      );
    }),
  );

  for (const streams of [true, false])
    it.effect(
      `a spend cap's item marked done stays done when the cap still stands (${streams ? "after" : "before"} a reply began)`,
      () =>
        Effect.gen(function* () {
          yield* TestClock.setTime(Date.now());
          const world = yield* makeWorld;
          yield* withServer(
            world,
            Effect.gen(function* () {
              const store = yield* ThreadStore;
              const waits = yield* ThreadWaits;
              const runtimes = yield* ThreadRuntimes;
              const fake = yield* FakeAgentControl;
              const { threadId, session } = yield* raised(world, []);
              yield* runtimes.send(threadId, { text: "go on" });
              yield* waitSent(threadId, 2);
              yield* refusedAt(session, "$0.48", streams);
              yield* settle;
              const [item, ...more] = yield* waits.open(threadId);
              expect(item).toMatchObject({ kind: "action", title: SPEND_CAP_WAIT_TITLE });
              expect(more).toEqual([]);

              // Done tells the thread once, in case the cap was raised. It wasn't.
              yield* userResolves(threadId, item!.id);
              yield* after(WAIT_RESOLVE_UNDO_MS * 2);
              expect(yield* newsSent(threadId)).toHaveLength(1);
              yield* refusedAt(session, "$0.48", streams);
              yield* settle;
              expect(yield* waits.open(threadId)).toEqual([]);
              expect((yield* store.getThread(threadId)).lastError).toMatchObject({
                httpStatus: 402,
              });
              for (const wait of WAIT_WAKE_RETRIES) {
                yield* catchUp;
                yield* after(Duration.toMillis(wait));
              }
              expect(yield* newsSent(threadId)).toHaveLength(1);
              expect(yield* owed(threadId)).toEqual([]);

              // A higher cap reached in its turn is news to the user again.
              yield* runtimes.send(threadId, { text: "The cap is $1.00 now." });
              const resumed = yield* waitReal(
                "the message after the cap was raised",
                Effect.sync(() =>
                  fake.sessions.find(
                    (each) =>
                      each.options.threadId === threadId &&
                      each.sent.at(-1)?.text.includes("The cap is $1.00"),
                  ),
                ),
              );
              // Words of the user's the agent never began on go with it again.
              if (!streams)
                expect(resumed.sent.at(-1)?.text).toContain(
                  `The user marked done: "${SPEND_CAP_WAIT_TITLE}"`,
                );
              yield* refusedAt(resumed, "$1.00", streams);
              yield* settle;
              expect(yield* waits.open(threadId)).toEqual([
                expect.objectContaining({ title: SPEND_CAP_WAIT_TITLE }),
              ]);
            }),
            CAP,
          );
        }),
    );

  it.effect(
    "a wake that couldn't be sent is tried again, though a cap refused the turn before",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.now());
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const waits = yield* ThreadWaits;
            const fake = yield* FakeAgentControl;
            const { threadId, session } = yield* raised(world, []);
            yield* (yield* ThreadRuntimes).send(threadId, { text: "go on" });
            yield* waitSent(threadId, 2);
            yield* refusedAt(session, "$0.48", true);
            yield* settle;
            const [item] = yield* waits.open(threadId);
            // The cap was raised, and the agent's machine was away as the thread was to be told.
            yield* fake.setSendRefusal(() => {
              throw new Error("the machine is away");
            });
            yield* userResolves(threadId, item!.id);
            yield* after(WAIT_RESOLVE_UNDO_MS * 2);
            expect(yield* owed(threadId)).toHaveLength(1);
            yield* fake.setSendRefusal(undefined);
            yield* after(2 * 60_000);
            const news = yield* newsSent(threadId);
            expect(news.at(-1)?.text).toContain(`The user marked done: "${SPEND_CAP_WAIT_TITLE}"`);
            expect(yield* owed(threadId)).toEqual([]);
          }),
          CAP,
        );
      }),
  );

  it.effect("a spend cap's item one person settled is raised for the next one refused there", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const waits = yield* ThreadWaits;
          const runtimes = yield* ThreadRuntimes;
          const { threadId, session } = yield* raised(world, []);
          const refusedFor = (person: string, sends: number) =>
            Effect.gen(function* () {
              yield* runtimes
                .send(threadId, { text: "go on" })
                .pipe(Effect.provideService(ActingPerson, person));
              yield* waitSent(threadId, sends);
              yield* refusedAt(session, "$0.48", true);
              yield* settle;
              return yield* waits.open(threadId);
            });
          const [adas] = yield* refusedFor("person_ada", 2);
          expect(adas).toMatchObject({ person: "person_ada" });
          yield* userResolves(threadId, adas!.id);
          expect(yield* refusedFor("person_ada", 3)).toEqual([]);
          expect(yield* refusedFor("person_bo", 4)).toEqual([
            expect.objectContaining({ title: SPEND_CAP_WAIT_TITLE, person: "person_bo" }),
          ]);
        }),
        CAP,
      );
    }),
  );

  it.effect("what a thread couldn't be told goes with its next message", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      yield* settledWhereNothingOpens(world, (threadId) =>
        Effect.gen(function* () {
          const fake = yield* FakeAgentControl;
          const runtimes = yield* ThreadRuntimes;
          yield* after(WAIT_RESOLVE_UNDO_MS);
          for (const wait of WAIT_WAKE_RETRIES) yield* after(Duration.toMillis(wait));
          expect(yield* owed(threadId)).toEqual([]);
          yield* fake.setUnavailable(undefined);
          yield* runtimes.send(threadId, { text: "carry on" });
          const session = yield* waitSent(threadId, 1);
          expect(session.sent[0]?.text).toContain("carry on");
          expect(session.sent[0]?.text).toContain('The user marked done: "Review the plan"');
        }),
      );
    }),
  );

  const firstTries = 3;

  /** Lets the first `firstTries` tries of a thread that can't start fail. */
  const failFirstTries = Effect.gen(function* () {
    yield* after(WAIT_RESOLVE_UNDO_MS);
    for (const wait of WAIT_WAKE_RETRIES.slice(0, firstTries - 1))
      yield* after(Duration.toMillis(wait));
  });

  it.effect("a change to the thread's other items doesn't bring the next try forward", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      yield* settledWhereNothingOpens(world, (threadId, starts) =>
        Effect.gen(function* () {
          yield* failFirstTries;
          expect(starts()).toBe(firstTries);
          yield* addItem(threadId, "Another item");
          yield* after(1_000);
          expect(starts()).toBe(firstTries);
          yield* after(Duration.toMillis(WAIT_WAKE_RETRIES[firstTries - 1]!));
          expect(starts()).toBe(firstTries + 1);
        }),
      );
    }),
  );

  it.effect("an item settled while a thread can't start gets all its own tries", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      yield* settledWhereNothingOpens(world, (threadId, starts) =>
        Effect.gen(function* () {
          yield* failFirstTries;
          yield* userResolves(threadId, yield* addItem(threadId, "Approve the rollout"));
          yield* after(WAIT_RESOLVE_UNDO_MS);
          expect(starts()).toBe(firstTries + 1);
          for (const [at, wait] of WAIT_WAKE_RETRIES.entries()) {
            expect(yield* owed(threadId)).toHaveLength(2);
            yield* after(Duration.toMillis(wait));
            expect(starts()).toBe(firstTries + 2 + at);
          }
          expect(yield* owed(threadId)).toEqual([]);
        }),
      );
    }),
  );

  it.effect("a thread archived while it can't start isn't said to have been given up", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      yield* settledWhereNothingOpens(world, (threadId, starts) =>
        Effect.gen(function* () {
          const runtimes = yield* ThreadRuntimes;
          const store = yield* ThreadStore;
          yield* failFirstTries;
          yield* runtimes.updateThread(threadId, (t) => ({ ...t, parked: true }));
          for (const wait of WAIT_WAKE_RETRIES) yield* after(Duration.toMillis(wait));
          expect(starts()).toBe(firstTries);
          expect((yield* store.getThread(threadId)).lastError?.text).not.toContain(
            WAIT_WAKE_GAVE_UP,
          );
        }),
      );
    }),
  );

  it.effect("news the agent refuses each time is given up too, and stays given up", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const { threadId, session, ids } = yield* raised(world, ["Review the plan"]);
          yield* userResolves(threadId, ids[0]!);
          yield* after(WAIT_RESOLVE_UNDO_MS);
          for (const wait of [...WAIT_WAKE_RETRIES, Duration.hours(1)]) {
            // An item added while the news is with the agent, as a spend cap's refusal does.
            yield* addItem(threadId, "Another item");
            yield* settle;
            yield* session.emit(
              { type: "turnEnd", reason: "error", error: "The provider refused it." },
              { type: "status", status: "idle" },
            );
            yield* settle;
            yield* catchUp;
            yield* after(Duration.toMillis(wait));
          }
          expect(yield* newsSent(threadId)).toHaveLength(WAIT_WAKE_RETRIES.length + 1);
          expect(yield* owed(threadId)).toEqual([]);
          expect((yield* store.getThread(threadId)).lastError?.text).toContain(WAIT_WAKE_GAVE_UP);
        }),
      );
    }),
  );

  it.effect("a wake held behind a busy turn goes nowhere once the item is reopened", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const waits = yield* ThreadWaits;
          const { threadId, session, ids } = yield* busy(world, ["Review the mock"]);
          yield* userResolves(threadId, ids[0]!);
          yield* after(WAIT_RESOLVE_UNDO_MS * 2);
          expect(session.sent).toHaveLength(2);
          yield* waits.resolve(threadId, ids[0]!, undefined);
          yield* completeTurn(session);
          yield* after(WAIT_RESOLVE_UNDO_MS * 3);
          expect(session.sent).toHaveLength(2);
          expect(yield* newsSent(threadId)).toEqual([]);
        }),
      );
    }),
  );

  it.effect("a message that carries the news first leaves the held wake nothing to send", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const runtimes = yield* ThreadRuntimes;
          const { threadId, session, ids } = yield* busy(world, ["Review the mock"]);
          yield* runtimes.send(threadId, { text: "and then this" });
          yield* userResolves(threadId, ids[0]!);
          yield* after(WAIT_RESOLVE_UNDO_MS * 2);
          // The queued message starts the next turn at once: the thread is never seen idle.
          yield* session.completeTurn();
          yield* waitSent(threadId, 3);
          expect(session.sent[2]?.text).toContain("and then this");
          expect(session.sent[2]?.text).toContain('The user marked done: "Review the mock"');
          yield* completeTurn(session);
          yield* after(WAIT_RESOLVE_UNDO_MS * 3);
          expect(session.sent).toHaveLength(3);
          expect(yield* newsSent(threadId)).toEqual([]);
        }),
      );
    }),
  );

  it.effect("a wake held behind a turn the user then stops isn't sent", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const runtimes = yield* ThreadRuntimes;
          const { threadId, session, ids } = yield* busy(world, ["Check the dashboard"]);
          yield* userResolves(threadId, ids[0]!);
          yield* after(WAIT_RESOLVE_UNDO_MS * 2);
          yield* runtimes.interrupt(threadId, { by: { kind: "user" } });
          yield* after(WAIT_RESOLVE_UNDO_MS * 3);
          expect(session.sent).toHaveLength(2);
          expect(yield* newsSent(threadId)).toEqual([]);
        }),
      );
    }),
  );

  it.effect("a thread the user stopped stays unwoken after a restart", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      const { threadId, ids } = yield* withServer(
        world,
        Effect.gen(function* () {
          const runtimes = yield* ThreadRuntimes;
          const made = yield* raised(world, ["Check the dashboard"]);
          yield* runtimes.send(made.threadId, { text: "keep going" });
          yield* waitSent(made.threadId, 2);
          yield* runtimes.interrupt(made.threadId, { by: { kind: "user" } });
          yield* settle;
          return made;
        }),
      );
      yield* withServer(
        world,
        Effect.gen(function* () {
          yield* userResolves(threadId, ids[0]!);
          yield* after(WAIT_RESOLVE_UNDO_MS * 3);
          expect(yield* newsSent(threadId)).toEqual([]);
          expect(yield* owed(threadId)).toEqual([]);
        }),
      );
    }),
  );

  it.effect("an item the user added for themselves wakes nobody", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const handlers = yield* threadWaitHandlers;
          const { threadId, session } = yield* raised(world, []);
          const message = (yield* store.listMessages(threadId)).find((m) => m.role === "user");
          const item = yield* handlers["thread.addWait"]({
            threadId,
            messageId: MessageId.make(message!.id),
            kind: "action",
            title: "Book the room",
          });
          yield* userResolves(threadId, item.id);
          yield* after(WAIT_RESOLVE_UNDO_MS * 3);
          expect(session.sent).toHaveLength(1);
          expect(yield* owed(threadId)).toEqual([]);
        }),
      );
    }),
  );

  it.effect("an orchestrator's item wakes nobody: its digest tells it", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { thread } = yield* openOrchestrator(world);
          const added = yield* runTool(thread.id, "wait_on_user", {
            kind: "review",
            title: "Review the plan",
          });
          yield* userResolves(thread.id, (added as { id: WaitId }).id);
          yield* after(WAIT_RESOLVE_UNDO_MS * 3);
          expect(yield* newsSent(thread.id)).toEqual([]);
          expect(yield* owed(thread.id)).toEqual([]);
        }),
      );
    }),
  );

  it.effect("a wake more than a day overdue isn't sent, after a long time down", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      const threadId = yield* withServer(
        world,
        Effect.gen(function* () {
          const { threadId: raisedIn, ids } = yield* raised(world, ["Review the plan"]);
          yield* userResolves(raisedIn, ids[0]!);
          return raisedIn;
        }),
      );
      yield* TestClock.adjust(WAIT_WAKE_MAX_AGE_MS + WAIT_RESOLVE_UNDO_MS * 2);
      yield* withServer(
        world,
        Effect.gen(function* () {
          yield* after(WAIT_RESOLVE_UNDO_MS);
          expect(yield* newsSent(threadId)).toEqual([]);
          expect(yield* owed(threadId)).toEqual([]);
        }),
      );
    }),
  );

  it.effect("a wake the agent refuses mid-turn is owed again and goes at the turn's end", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const fake = yield* FakeAgentControl;
          const runtimes = yield* ThreadRuntimes;
          const { threadId, session, ids } = yield* raised(world, ["Review the mock"]);
          yield* runtimes.send(threadId, { text: "keep going" });
          yield* waitSent(threadId, 2);
          yield* fake.setSteerFails(true);
          yield* userResolves(threadId, ids[0]!);
          yield* after(WAIT_RESOLVE_UNDO_MS * 2);
          expect(session.steered).toEqual([]);
          yield* fake.setSteerFails(false);
          yield* session.completeTurn();
          yield* waitSent(threadId, 3);
          expect(session.sent[2]?.text).toContain(WAIT_NEWS_TEXT);
          expect(session.sent[2]?.text).toContain('The user marked done: "Review the mock"');
        }),
      );
    }),
  );

  it.effect("a wake turn the agent refuses is owed again and sent on the retry", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const fake = yield* FakeAgentControl;
          const { threadId, ids } = yield* raised(world, ["Review the mock"]);
          yield* fake.setSendRefusal((input) => input.text.includes(WAIT_NEWS_TEXT));
          yield* userResolves(threadId, ids[0]!);
          yield* after(WAIT_RESOLVE_UNDO_MS * 2);
          expect(yield* newsSent(threadId)).toHaveLength(1);
          yield* fake.setSendRefusal(undefined);
          yield* after(2 * 60_000);
          const news = yield* newsSent(threadId);
          expect(news).toHaveLength(2);
          expect(news[1]?.text).toContain('The user marked done: "Review the mock"');
        }),
      );
    }),
  );

  it.effect("a message steered into the turn carries the news: the wake sends nothing", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const runtimes = yield* ThreadRuntimes;
          const { threadId, session, ids } = yield* raised(world, ["Review the mock"]);
          yield* runtimes.send(threadId, { text: "keep going" });
          yield* waitSent(threadId, 2);
          yield* userResolves(threadId, ids[0]!);
          yield* runtimes.steer(threadId, { text: "and this too" });
          expect(session.steered.at(-1)?.text).toContain('The user marked done: "Review the mock"');
          yield* after(WAIT_RESOLVE_UNDO_MS * 2);
          yield* completeTurn(session);
          yield* after(WAIT_RESOLVE_UNDO_MS * 3);
          expect(yield* newsSent(threadId)).toEqual([]);
        }),
      );
    }),
  );

  it.effect("a pause that starts while the wake waits behind a turn holds it", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const fake = yield* FakeAgentControl;
          const orchestration = yield* Orchestration;
          const { session: lead, workspaceId } = yield* openOrchestrator(world);
          yield* fake.setSteerCapability(false);
          const { result, session } = yield* spawn(lead, { feature: "packing" });
          const worker = result.threadId;
          const added = yield* runTool(worker, "wait_on_user", {
            kind: "review",
            title: "Review the controls",
          });
          yield* userResolves(worker, (added as { id: WaitId }).id);
          yield* after(WAIT_RESOLVE_UNDO_MS * 2);
          yield* orchestration.setPaused(workspaceId, true);
          yield* session.completeTurn();
          yield* settle;
          yield* after(3 * 60_000);
          expect(session.sent).toHaveLength(1);
          yield* orchestration.setPaused(workspaceId, false);
          yield* settle;
          // Let the scheduled resume actually send before the one-minute retry can run.
          const resumeAfter = pauseResumePlan([worker], 0).get(worker)!;
          yield* after(resumeAfter);
          yield* sentCount(worker, 2);
          yield* after(3 * 60_000 - resumeAfter);
          // The pause's own resume message carries the news, and nothing else repeats it.
          const told = fake.sessions
            .filter((each) => each.options.threadId === worker)
            .flatMap((each) => each.sent)
            .filter((input) => input.text.includes('The user marked done: "Review the controls"'));
          expect(told).toHaveLength(1);
          expect(yield* newsSent(worker)).toEqual([]);
        }),
      );
    }),
  );
});

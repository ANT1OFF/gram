import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl } from "./fake-agent.ts";
import { STEER_WAIT } from "./steer-landed.ts";
import {
  makeRuntimeTestLayer,
  recordingObserver,
  RuntimeTestLayer,
  waitFor,
} from "./test-harness.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

const KEEP = { pastCard: true, keep: true } as const;

/** Run once, after the next save of a message `X`, before anything else happens. */
const afterSave: { run?: Effect.Effect<void> | undefined } = {};

const layerAt = (file: string) =>
  makeRuntimeTestLayer(
    undefined,
    undefined,
    undefined,
    undefined,
    Layer.effect(ThreadStore)(
      Effect.map(ThreadStore, (store) => ({
        ...store,
        upsertMessage: (...args: Parameters<typeof store.upsertMessage>) =>
          store.upsertMessage(...args).pipe(
            Effect.tap(() => {
              const run = JSON.stringify(args[1].parts).includes('"X"') ? afterSave.run : undefined;
              if (run !== undefined) afterSave.run = undefined;
              return run ?? Effect.void;
            }),
          ),
      })),
    ).pipe(Layer.provideMerge(ThreadStore.layerSqlite(file))),
  );

/** A folder with the live server's database, and `crash`, which copies it as a crash leaves it. */
const databases = Effect.gen(function* () {
  const dir = mkdtempSync(join(tmpdir(), "gram-steer-"));
  yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(dir, { recursive: true })));
  const live = join(dir, "live.db");
  const crashed = join(dir, "crashed.db");
  const crash = Effect.sync(() => {
    for (const suffix of ["", "-wal", "-shm"])
      if (existsSync(live + suffix)) copyFileSync(live + suffix, crashed + suffix);
  });
  return { live, crashed, crash };
});

const settle = Effect.gen(function* () {
  for (let i = 0; i < 100; i++) yield* Effect.yieldNow;
});

/** A running thread whose agent holds each steer until `release`. */
const running = Effect.gen(function* () {
  const runtimes = yield* ThreadRuntimes;
  const fake = yield* FakeAgentControl;
  const thread = yield* runtimes.create({
    projectRoot: "/work/repo",
    checkout: { kind: "main", path: "/work/repo" },
    input: { text: "one" },
  });
  const session = yield* waitFor(
    "the first send",
    fake.latest(thread.id).pipe(Effect.map((s) => s.sent.length === 1 && s)),
  );
  yield* waitFor("the turn", runtimes.status(thread.id).pipe(Effect.map((s) => s === "running")));
  const asked = yield* Deferred.make<void>();
  const released = yield* Deferred.make<void>();
  yield* fake.setSteerHold(
    Deferred.succeed(asked, undefined).pipe(Effect.andThen(Deferred.await(released))),
  );
  return {
    runtimes,
    fake,
    thread,
    session,
    asked: Deferred.await(asked),
    release: Deferred.succeed(released, undefined),
  };
});

/** Where `X` is: its rows in the conversation, whether marked, and its places on the queue. */
const whereIsX = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const rows = (yield* store.listMessages(threadId)).filter((message) =>
      message.parts.some((part) => part.type === "text" && part.text === "X"),
    );
    return {
      conversation: rows.map((row) => (row.metadata?.unconfirmed === true ? "marked" : "plain")),
      queue: (yield* store.listQueue(threadId)).map((item) => item.input.text),
    };
  });

/** Boots a server over `file`, lets it send what it would, and says where `X` went. */
const afterBoot = (file: string, threadId: ThreadId) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const fake = yield* FakeAgentControl;
    yield* runtimes.sendQueuedAtBoot;
    yield* settle;
    const sent = fake.sessions
      .flatMap((session) => [...session.sent, ...session.steered])
      .filter((input) => input.text === "X").length;
    return { ...(yield* whereIsX(threadId)), sent };
  }).pipe(Effect.provide(layerAt(file)));

const KEPT = { conversation: ["marked"], queue: [], sent: 0 };
const SENT_ONCE = { conversation: ["plain"], queue: [], sent: 1 };

describe("a person's steer", () => {
  for (const from of ["the composer", "the queue"] as const)
    it.effect(
      `from ${from} is saved before it goes out, so a crash keeps it and never resends it`,
      () =>
        Effect.gen(function* () {
          const { live, crashed, crash } = yield* databases;
          const threadId = yield* Effect.gen(function* () {
            const { runtimes, thread, asked, release } = yield* running;
            if (from === "the queue") yield* runtimes.send(thread.id, { text: "X" });
            const queued = (yield* runtimes.snapshot)[0]!.queue[0]?.id;
            const steering = yield* Effect.forkScoped(
              queued === undefined
                ? runtimes.steer(thread.id, { text: "X" }, KEEP)
                : runtimes.steerQueued(thread.id, queued),
            );
            yield* asked;
            yield* crash;
            yield* release;
            yield* Fiber.join(steering);
            expect(yield* whereIsX(thread.id)).toEqual({ conversation: ["plain"], queue: [] });
            return thread.id;
          }).pipe(Effect.scoped, Effect.provide(layerAt(live)));
          expect(yield* afterBoot(crashed, threadId)).toEqual(KEPT);
        }),
    );

  it.effect("is kept, and never resent, when Gram quits before the agent answers", () =>
    Effect.gen(function* () {
      const { live } = yield* databases;
      const threadId = yield* Effect.gen(function* () {
        const { runtimes, thread, asked } = yield* running;
        yield* Effect.forkScoped(runtimes.steer(thread.id, { text: "X" }, KEEP));
        yield* asked;
        return thread.id;
      }).pipe(Effect.scoped, Effect.provide(layerAt(live)));
      expect(yield* afterBoot(live, threadId)).toEqual(KEPT);
    }),
  );

  it.effect("is sent once at boot when a crash falls between its save and its steer", () =>
    Effect.gen(function* () {
      const { live, crashed, crash } = yield* databases;
      const threadId = yield* Effect.gen(function* () {
        const { runtimes, thread, asked, release } = yield* running;
        afterSave.run = crash;
        const steering = yield* Effect.forkScoped(runtimes.steer(thread.id, { text: "X" }, KEEP));
        yield* asked;
        yield* release;
        yield* Fiber.join(steering);
        return thread.id;
      }).pipe(Effect.scoped, Effect.provide(layerAt(live)));
      expect(yield* afterBoot(crashed, threadId)).toEqual(SENT_ONCE);
    }),
  );

  it.effect("is sent once at boot when a crash finds it waiting behind an earlier steer", () =>
    Effect.gen(function* () {
      const { live, crashed, crash } = yield* databases;
      const threadId = yield* Effect.gen(function* () {
        const { runtimes, thread, asked, release } = yield* running;
        const earlier = yield* Effect.forkScoped(runtimes.steer(thread.id, { text: "W" }, KEEP));
        yield* asked;
        const steering = yield* Effect.forkScoped(runtimes.steer(thread.id, { text: "X" }, KEEP));
        yield* settle;
        expect((yield* runtimes.snapshot)[0]!.queue.map((item) => item.input.text)).toEqual(["X"]);
        yield* crash;
        yield* release;
        yield* Fiber.join(earlier);
        yield* Fiber.join(steering);
        return thread.id;
      }).pipe(Effect.scoped, Effect.provide(layerAt(live)));
      expect(yield* afterBoot(crashed, threadId)).toEqual(SENT_ONCE);
    }),
  );

  it.effect(
    "waits on the queue, told so, when the agent refuses it, and goes once after the turn",
    () =>
      Effect.gen(function* () {
        const { live } = yield* databases;
        yield* Effect.gen(function* () {
          const { runtimes, fake, thread, session, release } = yield* running;
          const watched = recordingObserver();
          yield* runtimes.observe(watched.observer);
          yield* release;
          yield* fake.setSteerFails(true);
          const failed = yield* Effect.flip(runtimes.steer(thread.id, { text: "X" }, KEEP));
          expect(failed).toMatchObject({ _tag: "InvalidState", kept: "queue" });
          yield* settle;
          expect(watched.seen).toContain("input:X");
          expect(yield* whereIsX(thread.id)).toEqual({ conversation: [], queue: ["X"] });
          yield* session.completeTurn();
          yield* waitFor(
            "its own turn",
            Effect.sync(() => session.sent.length === 2),
          );
          expect(session.sent.map((input) => input.text)).toEqual(["one", "X"]);
          expect(yield* whereIsX(thread.id)).toMatchObject({ conversation: ["plain"] });
        }).pipe(Effect.scoped, Effect.provide(layerAt(live)));
      }),
  );

  it.effect("goes once through the queue when the turn ends while it waits to steer", () =>
    Effect.gen(function* () {
      const { runtimes, thread, session, asked, release } = yield* running;
      const earlier = yield* Effect.forkScoped(runtimes.steer(thread.id, { text: "W" }, KEEP));
      yield* asked;
      const steering = yield* Effect.forkScoped(runtimes.steer(thread.id, { text: "X" }, KEEP));
      yield* waitFor(
        "the pending steer",
        whereIsX(thread.id).pipe(Effect.map((x) => x.queue.includes("X"))),
      );
      yield* session.completeTurn();
      yield* release;
      yield* Fiber.join(earlier);
      yield* Fiber.join(steering);
      expect(session.steered.map((input) => input.text)).toEqual(["W"]);
      expect(session.sent.map((input) => input.text)).toEqual(["one", "X"]);
      expect(yield* whereIsX(thread.id)).toEqual({ conversation: ["plain"], queue: [] });
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );

  it.effect("waits behind an earlier one the agent refused, so the two go in order", () =>
    Effect.gen(function* () {
      const { live } = yield* databases;
      yield* Effect.gen(function* () {
        const { runtimes, fake, thread, session, asked, release } = yield* running;
        yield* fake.setSteerFails(true);
        const earlier = yield* Effect.forkScoped(
          Effect.flip(runtimes.steer(thread.id, { text: "W" }, KEEP)),
        );
        yield* asked;
        yield* fake.setSteerHold(fake.setSteerFails(false));
        const later = yield* Effect.forkScoped(
          Effect.exit(runtimes.steer(thread.id, { text: "X" }, KEEP)),
        );
        yield* settle;
        yield* release;
        expect(yield* Fiber.join(earlier)).toMatchObject({ kept: "queue" });
        yield* Fiber.join(later);
        expect(session.steered).toEqual([]);
        expect((yield* runtimes.snapshot)[0]!.queue.map((item) => item.input.text)).toEqual([
          "W",
          "X",
        ]);
        expect(yield* whereIsX(thread.id)).toMatchObject({ conversation: [] });
      }).pipe(Effect.scoped, Effect.provide(layerAt(live)));
    }),
  );

  it.effect(
    "goes once, and nothing fails, when it is also steered from the queue as it waits",
    () =>
      Effect.gen(function* () {
        const { live } = yield* databases;
        yield* Effect.gen(function* () {
          const { runtimes, thread, session, asked, release } = yield* running;
          const earlier = yield* Effect.forkScoped(runtimes.steer(thread.id, { text: "W" }, KEEP));
          yield* asked;
          const steering = yield* Effect.forkScoped(runtimes.steer(thread.id, { text: "X" }, KEEP));
          yield* settle;
          const waiting = (yield* runtimes.snapshot)[0]!.queue[0]!;
          expect(waiting.input.text).toBe("X");
          const pressed = yield* Effect.forkScoped(runtimes.steerQueued(thread.id, waiting.id));
          yield* settle;
          yield* release;
          yield* Fiber.join(earlier);
          yield* Fiber.join(steering);
          yield* Fiber.join(pressed);
          expect(session.steered.map((input) => input.text)).toEqual(["W", "X"]);
        }).pipe(Effect.scoped, Effect.provide(layerAt(live)));
      }),
  );

  it.effect("fails, kept nowhere, when the thread closes as it waits behind an earlier steer", () =>
    Effect.gen(function* () {
      const { live } = yield* databases;
      yield* Effect.gen(function* () {
        const { runtimes, thread, session, asked, release } = yield* running;
        yield* Effect.forkScoped(Effect.exit(runtimes.steer(thread.id, { text: "W" }, KEEP)));
        yield* asked;
        const steering = yield* Effect.forkScoped(
          Effect.flip(runtimes.steer(thread.id, { text: "X" }, KEEP)),
        );
        yield* settle;
        yield* runtimes.close(thread.id);
        yield* release;
        const failed = yield* Fiber.join(steering);
        expect(failed).toMatchObject({ _tag: "InvalidState" });
        expect(failed).not.toHaveProperty("kept");
        expect(session.steered.map((input) => input.text)).not.toContain("X");
      }).pipe(Effect.scoped, Effect.provide(layerAt(live)));
    }),
  );

  it.effect("stays in the conversation, marked, when the agent never answers", () =>
    Effect.gen(function* () {
      const { live } = yield* databases;
      yield* Effect.gen(function* () {
        const { runtimes, thread, session, asked } = yield* running;
        const watched = recordingObserver();
        yield* runtimes.observe(watched.observer);
        const steering = yield* Effect.forkScoped(
          Effect.flip(runtimes.steer(thread.id, { text: "X" }, KEEP)),
        );
        yield* asked;
        yield* TestClock.adjust(STEER_WAIT);
        expect(yield* Fiber.join(steering)).toMatchObject({ _tag: "SteerUnconfirmed" });
        yield* settle;
        expect(watched.seen).toContain("input:X");
        yield* session.completeTurn();
        yield* settle;
        expect(yield* whereIsX(thread.id)).toEqual({ conversation: ["marked"], queue: [] });
        expect(session.sent.map((input) => input.text)).toEqual(["one"]);
      }).pipe(Effect.scoped, Effect.provide(layerAt(live)));
    }),
  );

  it.effect("leaves nothing behind when its caller asked to deliver a refused one itself", () =>
    Effect.gen(function* () {
      const { live } = yield* databases;
      yield* Effect.gen(function* () {
        const { runtimes, fake, thread, release } = yield* running;
        yield* release;
        yield* fake.setSteerFails(true);
        const failed = yield* Effect.flip(runtimes.steer(thread.id, { text: "X" }));
        expect(failed).not.toHaveProperty("kept");
        expect(yield* whereIsX(thread.id)).toEqual({ conversation: [], queue: [] });
      }).pipe(Effect.scoped, Effect.provide(layerAt(live)));
    }),
  );
});

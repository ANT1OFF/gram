import { describe, expect, it } from "@effect/vitest";
import type { ThreadId, TurnId, UserInput } from "@gram/contracts";
import { stopNote } from "@gram/agents";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { ThreadStore } from "../persistence/thread-store.ts";
import { AgentHosts } from "./agent-hosts.ts";
import { FakeAgentAdapter, FakeAgentControl } from "./fake-agent.ts";
import { makeRuntimeTestLayer, recordingObserver, waitFor } from "./test-harness.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

const heldOpen = (at: "open" | "events" = "open", nth = 1) => {
  const entered = Deferred.makeUnsafe<void>();
  const release = Deferred.makeUnsafe<void>();
  const hold = Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release)));
  let opens = 0;
  const agents = Layer.effectContext(
    Effect.gen(function* () {
      const hosts = yield* AgentHosts;
      const fake = yield* FakeAgentControl;
      return Context.make(
        AgentHosts,
        AgentHosts.of({
          get: (kind) =>
            hosts.get(kind).pipe(
              Effect.map((host) => ({
                ...host,
                open: (options) => {
                  const open = host.open(options);
                  if (++opens !== nth) return open;
                  return at === "open"
                    ? Effect.andThen(hold, open)
                    : Effect.map(open, (session) => ({
                        ...session,
                        events: Stream.unwrap(Effect.as(hold, session.events)),
                      }));
                },
              })),
            ),
        }),
      ).pipe(Context.add(FakeAgentControl, fake));
    }),
  ).pipe(Layer.provide(FakeAgentAdapter));
  const created = Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const fake = yield* FakeAgentControl;
    const store = yield* ThreadStore;
    const { id } = yield* runtimes.create({
      projectRoot: "/work/repo",
      checkout: { kind: "main", path: "/work/repo" },
      input: { text: "one" },
    });
    return { runtimes, fake, store, id, release };
  });
  const opening = Effect.tap(created, () => Deferred.await(entered));
  /** The first message answered and its session closed, then a second whose session is held open. */
  const reopening = (second: UserInput) =>
    Effect.gen(function* () {
      const each = yield* created;
      const session = yield* waitFor(
        "the first send",
        each.fake.latest(each.id).pipe(Effect.map((s) => s.sent.length === 1 && s)),
      );
      yield* session.completeTurn("noted");
      yield* statusOf(each.id, "idle");
      yield* Effect.andThen(TestClock.adjust("15 minutes"), statusOf(each.id, "cold"));
      yield* each.runtimes.send(each.id, second);
      yield* Deferred.await(entered);
      return { ...each, session };
    });
  return {
    opening,
    reopening,
    layer: makeRuntimeTestLayer(undefined, undefined, undefined, agents),
  };
};

const userTexts = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    return (yield* store.listMessages(threadId))
      .filter((m) => m.role === "user")
      .flatMap((m) => m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])));
  });

const statusOf = (threadId: ThreadId, status: string) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    return yield* waitFor(
      `status ${status}`,
      runtimes.status(threadId).pipe(Effect.map((s) => s === status)),
    );
  });

describe("Stop while the session opens", () => {
  it.effect("keeps the message in the feed without sending or requeuing it", () => {
    const { opening, layer } = heldOpen();
    return Effect.gen(function* () {
      const { runtimes, fake, store, id, release } = yield* opening;
      yield* runtimes.interrupt(id, { endLimitWait: true, by: { kind: "user" } });
      yield* Deferred.succeed(release, undefined);
      yield* TestClock.adjust("1 second");
      expect(fake.sessions.flatMap((s) => s.sent)).toEqual([]);
      expect(yield* runtimes.status(id)).toBe("idle");
      expect(yield* userTexts(id)).toEqual(["one"]);
      expect(yield* store.listQueue(id)).toEqual([]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("rests without waiting for open, then gives the next turn context once", () => {
    const { opening, layer } = heldOpen();
    return Effect.gen(function* () {
      const { runtimes, fake, store, id } = yield* opening;
      const [launch] = yield* store.listQueue(id);
      const { observer, ends } = recordingObserver();
      yield* runtimes.observe(observer);
      yield* runtimes.interrupt(id, { by: { kind: "user" } });
      yield* waitFor(
        "the turn end observer",
        Effect.sync(() => ends.length > 0),
      );
      expect(ends).toMatchObject([
        {
          turnId: launch!.turnId,
          reason: "interrupted",
          synthesized: true,
          stopAsked: true,
          producedOutput: false,
        },
      ]);
      expect(yield* runtimes.status(id)).toBe("idle");
      expect(yield* runtimes.openSessions).toBe(0);
      expect(yield* store.wakeStopOf(id)).toBe(launch!.turnId);
      expect(yield* store.listTurns(id)).toMatchObject([
        { id: launch!.turnId, reason: "interrupted" },
      ]);
      expect((yield* store.listMessages(id))[0]?.metadata?.turnEnd?.reason).toBe("interrupted");
      expect(yield* runtimes.send(id, { text: "two" })).toMatchObject({ queued: false });
      yield* statusOf(id, "running");
      const session = yield* fake.latest(id);
      expect(session.sent).toHaveLength(1);
      expect(session.sent[0]!.text).toContain("one");
      expect(session.sent[0]!.text.endsWith(stopNote({ kind: "user" }) + "\ntwo")).toBe(true);
      yield* session.completeTurn();
      yield* statusOf(id, "idle");
      yield* runtimes.send(id, { text: "three" });
      expect(session.sent[1]!.text).toBe("three");
      expect(yield* userTexts(id)).toEqual(["one", "two", "three"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("stops the open session before its first event, only for the launch's turn id", () => {
    const { opening, layer } = heldOpen("events");
    return Effect.gen(function* () {
      const { runtimes, fake, store, id, release } = yield* opening;
      const session = yield* fake.latest(id);
      const [launch] = yield* store.listQueue(id);
      yield* runtimes.interrupt(id, { turnId: "earlier" as TurnId });
      expect(yield* runtimes.status(id)).toBe("starting");
      expect(session.closed).toBe(false);
      yield* runtimes.interrupt(id, { turnId: launch!.turnId!, by: { kind: "gram" } });
      yield* Deferred.succeed(release, undefined);
      expect(session.closed).toBe(true);
      expect(session.sent).toEqual([]);
      expect(yield* runtimes.status(id)).toBe("idle");
      expect(yield* store.listQueue(id)).toEqual([]);
      expect(yield* store.wakeStopOf(id)).toBeUndefined();
    }).pipe(Effect.provide(layer));
  });

  it.effect("rests during slow cleanup and sends new input only to the next session", () => {
    const { opening, layer } = heldOpen("events");
    return Effect.gen(function* () {
      const fake = yield* FakeAgentControl;
      yield* fake.setCloseDelay("1 minute");
      const { runtimes, id } = yield* opening;
      yield* fake.setCloseDelay(undefined);
      const old = yield* fake.latest(id);
      const stopping = yield* Effect.forkScoped(runtimes.interrupt(id, { by: { kind: "user" } }));
      yield* waitFor(
        "the old session closing",
        Effect.sync(() => old.closing),
      );
      expect(yield* runtimes.status(id)).toBe("idle");
      expect(yield* runtimes.send(id, { text: "two" })).toEqual({ queued: true });
      expect(old.sent).toEqual([]);
      // The one who stopped it hears back after the watchdog; the next session still waits.
      yield* TestClock.adjust("5 seconds");
      yield* Fiber.join(stopping);
      expect(old.closed).toBe(false);
      expect(yield* fake.latest(id)).toBe(old);
      yield* TestClock.adjust("1 minute");
      yield* statusOf(id, "running");
      const next = yield* fake.latest(id);
      expect(next).not.toBe(old);
      expect(next.sent[0]!.text.endsWith(stopNote({ kind: "user" }) + "\ntwo")).toBe(true);
      expect(old.sent).toEqual([]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("an orchestrator's stop lets the messages behind the launch run in order", () => {
    const { opening, layer } = heldOpen();
    return Effect.gen(function* () {
      const { runtimes, fake, store, id } = yield* opening;
      yield* runtimes.send(id, { text: "two" });
      yield* runtimes.send(id, { text: "three" });
      const by = { kind: "thread", title: "Lead", orchestrator: true } as const;
      yield* runtimes.interrupt(id, { by, endLimitWait: true });
      yield* statusOf(id, "running");
      const session = yield* fake.latest(id);
      expect(session.sent).toHaveLength(1);
      expect(session.sent[0]!.text.endsWith(stopNote(by) + "\ntwo")).toBe(true);
      expect((yield* store.listQueue(id)).map((item) => item.input.text)).toEqual(["three"]);
      yield* session.completeTurn();
      yield* waitFor(
        "the next message",
        Effect.sync(() => session.sent.length === 2),
      );
      expect(session.sent[1]!.text).toBe("three");
      expect(yield* userTexts(id)).toEqual(["one", "two", "three"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("a stop Gram makes for its own upkeep leaves the launch to be sent", () => {
    const { opening, layer } = heldOpen();
    return Effect.gen(function* () {
      const { runtimes, fake, id, release } = yield* opening;
      yield* runtimes.interrupt(id);
      yield* Deferred.succeed(release, undefined);
      yield* statusOf(id, "running");
      expect((yield* fake.latest(id)).sent.map((input) => input.text)).toEqual(["one"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("a stop that names no one still stops the launch when it asks to", () => {
    const { opening, layer } = heldOpen();
    return Effect.gen(function* () {
      const { runtimes, fake, id, release } = yield* opening;
      yield* runtimes.interrupt(id, { launch: true });
      yield* Deferred.succeed(release, undefined);
      yield* TestClock.adjust("1 second");
      expect(yield* runtimes.status(id)).toBe("idle");
      expect(fake.sessions.flatMap((s) => s.sent)).toEqual([]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("is carried out when the one who asked goes away", () => {
    const { opening, layer } = heldOpen("events");
    return Effect.gen(function* () {
      const fake = yield* FakeAgentControl;
      yield* fake.setCloseDelay("2 seconds");
      const { runtimes, id } = yield* opening;
      yield* fake.setCloseDelay(undefined);
      const old = yield* fake.latest(id);
      const stopping = yield* Effect.forkScoped(runtimes.interrupt(id, { by: { kind: "user" } }));
      yield* waitFor(
        "the old session closing",
        Effect.sync(() => old.closing),
      );
      yield* Fiber.interrupt(stopping);
      yield* runtimes.send(id, { text: "two" });
      yield* TestClock.adjust("2 seconds");
      yield* statusOf(id, "running");
      expect((yield* fake.latest(id)).sent).toHaveLength(1);
      expect(old.sent).toEqual([]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("forks and rewinds at the reply before a stopped message", () => {
    const { reopening, layer } = heldOpen("open", 2);
    return Effect.gen(function* () {
      const { runtimes, fake, store, id, session } = yield* reopening({ text: "two" });
      yield* runtimes.interrupt(id, { by: { kind: "user" } });
      const [, reply] = yield* store.listMessages(id);
      const resumeAt = reply!.metadata?.agentMessageIds?.at(-1);
      expect(resumeAt).toBeDefined();
      const plan = yield* runtimes.forkTarget(id, undefined);
      expect(plan).toMatchObject({ messageId: reply!.id, resumeAt });
      yield* runtimes.send(id, { text: "three" });
      yield* statusOf(id, "running");
      const next = yield* fake.latest(id);
      expect(next.options.resumeId).toBe(session.agentSessionId);
      yield* next.completeTurn("done");
      yield* statusOf(id, "idle");
      const asked = (yield* store.listMessages(id)).findLast((m) => m.role === "user")!;
      expect((yield* runtimes.rewindTarget(id, asked.id)).resumeAt).toBe(resumeAt);
    }).pipe(Effect.provide(layer));
  });

  it.effect("gives the next turn the whole stopped message and its files", () => {
    const { reopening, layer } = heldOpen("open", 2);
    return Effect.gen(function* () {
      const long = `start ${"word ".repeat(2_000)}the very end`;
      const { runtimes, fake, store, id } = yield* reopening({
        text: long,
        attachments: [{ path: "/work/files/plan.png", mediaType: "image/png" }],
      });
      yield* runtimes.interrupt(id, { by: { kind: "user" } });
      // The session also comes back older than its thread, which it is still told.
      const [, reply] = yield* store.listMessages(id);
      for (const said of reply!.metadata!.agentMessageIds!) yield* fake.forgetSaid(said);
      yield* runtimes.send(id, { text: "three" });
      yield* statusOf(id, "running");
      const read = (yield* fake.latest(id)).sent[0]!.text;
      expect(read).toContain("the very end");
      expect(read).toContain("- /work/files/plan.png");
      expect(read).toContain("missing the thread's latest turns");
      expect(read.endsWith(stopNote({ kind: "user" }) + "\nthree")).toBe(true);
    }).pipe(Effect.provide(layer));
  });
});

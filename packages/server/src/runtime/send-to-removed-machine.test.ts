// A thread whose machine was removed for good can't open a session there again. What is sent to it is
// refused, so its sender knows; what already waited stays, and nothing sends it by itself later.
import { describe, expect, it } from "@effect/vitest";
import { HostId, HostUnavailable, QueueItemId, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { MACHINE_FORGOTTEN, MACHINE_REMOVED_UNSENT, WorkerHosts } from "../host/worker-host.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl } from "./fake-agent.ts";
import { makeRuntimeTestLayer, waitFor } from "./test-harness.ts";
import { MACHINE_REMOVED_CODE } from "./unsent-queue.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

const MACHINE = HostId.make("m-000000000000000000000043");

const onMachine = (machine: { paired: boolean; away?: boolean }) =>
  makeRuntimeTestLayer(
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    Layer.effect(
      WorkerHosts,
      Effect.gen(function* () {
        const local = (yield* WorkerHosts).local;
        const there = {
          ...local,
          id: MACHINE,
          git: { present: () => Effect.succeed(true) } as never,
        };
        const get = (id: HostId) =>
          Effect.suspend(() =>
            machine.paired && machine.away !== true
              ? Effect.succeed(there)
              : Effect.fail(
                  new HostUnavailable({
                    hostId: id,
                    message: machine.paired ? "put away" : MACHINE_FORGOTTEN,
                  }),
                ),
          );
        return WorkerHosts.fromHosts(
          local,
          [],
          get,
          yield* ThreadStore,
          () => true,
          undefined,
          get,
          () => undefined,
          () => machine.paired,
        );
      }),
    ).pipe(Layer.provide(WorkerHosts.layerLocalForTests)),
  );

const threadOnIt = Effect.gen(function* () {
  const runtimes = yield* ThreadRuntimes;
  return yield* runtimes.create({
    projectRoot: "/srv/work/repo",
    checkout: { kind: "main", path: "/srv/work/repo", hostId: MACHINE },
    resumeSessionId: "session-from-before",
  } as never);
});

const queueOf = (threadId: ThreadId) =>
  Effect.gen(function* () {
    return (yield* (yield* ThreadStore).listQueue(threadId)).map((item) => item.input.text);
  });

describe("a send to a thread whose machine was removed", () => {
  it.live("is refused with why, and leaves nothing queued", () => {
    const machine = { paired: true };
    return Effect.gen(function* () {
      const thread = yield* threadOnIt;
      machine.paired = false;
      const runtimes = yield* ThreadRuntimes;
      const answer = yield* runtimes.send(thread.id, { text: "deploy it" }).pipe(Effect.result);
      yield* Effect.sleep("300 millis");
      expect({ answer: answer._tag, queue: yield* queueOf(thread.id) }).toEqual({
        answer: "Failure",
        queue: [],
      });
      expect(answer).toMatchObject({ failure: { message: MACHINE_FORGOTTEN } });
      const notice = yield* runtimes
        .sendNotice(thread.id, "wake", { text: "wake up", wordsFrom: [] })
        .pipe(Effect.result);
      expect(notice._tag).toBe("Failure");
      expect(yield* queueOf(thread.id)).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(onMachine(machine)));
  });

  it.live("keeps what already waited, says so, and sends it only once the thread is moved", () => {
    const machine = { paired: true };
    return Effect.gen(function* () {
      const thread = yield* threadOnIt;
      const store = yield* ThreadStore;
      const runtimes = yield* ThreadRuntimes;
      const sent = Effect.map(FakeAgentControl, (fake) =>
        fake.sessions.flatMap((session) => session.sent.map((input) => input.text)),
      );
      yield* store.putQueue(thread.id, [
        { id: QueueItemId.make("old"), input: { text: "an old instruction" } },
      ]);

      yield* runtimes.leaveUnsentOn(MACHINE);
      expect((yield* store.getThread(thread.id)).lastError).toBeUndefined();

      machine.paired = false;
      yield* runtimes.leaveUnsentOn(MACHINE);
      const told = yield* store.getThread(thread.id);
      expect(told.lastError).toMatchObject({
        code: MACHINE_REMOVED_CODE,
        text: MACHINE_REMOVED_UNSENT,
      });
      yield* runtimes.sendQueuedAtBoot;
      expect((yield* store.getThread(thread.id)).lastError).toEqual(told.lastError);

      machine.paired = true;
      yield* runtimes.sendQueuedOn(MACHINE);
      yield* runtimes.sendQueuedAtBoot;
      yield* Effect.sleep("300 millis");
      expect(yield* sent).toEqual([]);
      expect(yield* queueOf(thread.id)).toEqual(["an old instruction"]);

      yield* runtimes.relocate(thread.id, {
        from: thread.checkout,
        prepare: Effect.succeed({ kind: "main", path: "/srv/work/repo" }),
      });
      yield* waitFor(
        "the message on the next machine",
        Effect.map(sent, (all) => all.length > 0),
      );
      expect(yield* sent).toEqual(["an old instruction"]);
      expect((yield* store.getThread(thread.id)).lastError).toBeUndefined();
    }).pipe(Effect.scoped, Effect.provide(onMachine(machine)));
  });

  it.live("tells of a queue an earlier run left on a machine that is gone, at boot", () => {
    const machine = { paired: true };
    return Effect.gen(function* () {
      const thread = yield* threadOnIt;
      const store = yield* ThreadStore;
      yield* store.putQueue(thread.id, [
        { id: QueueItemId.make("old"), input: { text: "an old instruction" } },
      ]);
      machine.paired = false;
      yield* (yield* ThreadRuntimes).sendQueuedAtBoot;
      const after = yield* store.getThread(thread.id);
      expect(after.lastError).toMatchObject({ code: MACHINE_REMOVED_CODE });
      expect(after.lastActivityAt).toBe(thread.lastActivityAt);
      expect(yield* queueOf(thread.id)).toEqual(["an old instruction"]);
    }).pipe(Effect.scoped, Effect.provide(onMachine(machine)));
  });

  it.live("sends what waited with the next message, once the same machine is back", () => {
    const machine = { paired: true };
    return Effect.gen(function* () {
      const thread = yield* threadOnIt;
      const store = yield* ThreadStore;
      const runtimes = yield* ThreadRuntimes;
      yield* store.putQueue(thread.id, [
        { id: QueueItemId.make("old"), input: { text: "an old instruction" } },
      ]);
      machine.paired = false;
      yield* runtimes.leaveUnsentOn(MACHINE);
      machine.paired = true;
      yield* runtimes.send(thread.id, { text: "carry on" });
      expect((yield* store.getThread(thread.id)).lastError).toBeUndefined();
      const fake = yield* FakeAgentControl;
      yield* waitFor(
        "the first message",
        Effect.sync(() => fake.sessions.some((session) => session.sent.length > 0)),
      );
      expect(fake.sessions[0]!.sent[0]!.text).toBe("an old instruction");
    }).pipe(Effect.scoped, Effect.provide(onMachine(machine)));
  });

  it.live("neither refuses nor marks as unsent what is for a machine that is only put away", () => {
    const machine = { paired: true, away: false };
    return Effect.gen(function* () {
      const thread = yield* threadOnIt;
      const store = yield* ThreadStore;
      const runtimes = yield* ThreadRuntimes;
      machine.away = true;
      const answer = yield* runtimes.send(thread.id, { text: "deploy it" }).pipe(Effect.result);
      expect(answer._tag).toBe("Success");
      yield* runtimes.leaveUnsentOn(MACHINE);
      yield* runtimes.sendQueuedAtBoot;
      yield* Effect.sleep("300 millis");
      expect(yield* queueOf(thread.id)).toEqual(["deploy it"]);
      expect((yield* store.getThread(thread.id)).lastError?.code).not.toBe(MACHINE_REMOVED_CODE);
      machine.away = false;
      yield* runtimes.sendQueuedOn(MACHINE);
      const fake = yield* FakeAgentControl;
      yield* waitFor(
        "the message once the machine is back",
        Effect.sync(() => fake.sessions.some(({ sent }) => sent[0]?.text === "deploy it")),
      );
    }).pipe(Effect.scoped, Effect.provide(onMachine(machine)));
  });
});

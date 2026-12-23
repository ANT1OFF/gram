// What a reply keeps when Gram restarts under it: the agent says it again to the next Gram, which has
// the copy the last one stored.

import { describe, expect, it } from "@effect/vitest";
import {
  HostUnavailable,
  LOCAL_HOST_ID,
  MessageId,
  type GramUIMessage,
  type ThreadId,
} from "@gram/contracts";
import { ProcLive, WorktreesLive } from "@gram/git";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { ThreadStore } from "../persistence/thread-store.ts";
import { replyStart } from "./test-harness.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";
import {
  REPLY,
  RUNNING,
  STARTS,
  eventually,
  turnsEnded,
  ran,
  lastReply,
  texts,
  steered,
  transcript,
  untilSaid,
  setUp,
  saidIn,
  shown,
} from "./kept-sessions-harness.ts";
import type { HostConnection } from "../host/protocol.ts";

const chart = { type: "file", url: "file:///srv/chart.png", mediaType: "image/png" } as const;
const chapter = (title: string) =>
  ({ type: "data-chapter", id: "chapter-1", data: { id: "chapter-1", title } }) as const;
const told = (message: GramUIMessage | undefined) =>
  (message?.parts ?? []).flatMap((part) =>
    part.type === "text"
      ? [part.text]
      : part.type === "file"
        ? ["chart"]
        : part.type === "data-chapter"
          ? [part.data.title]
          : "toolCallId" in part && "state" in part
            ? [part.state]
            : [],
  );
const calls = (toolCallId: string) =>
  ({
    type: "chunk",
    messageId: REPLY,
    chunk: { type: "tool-input-available", toolCallId, toolName: "Bash", input: {} },
  }) as const;

const heldAfterText =
  (gate: Deferred.Deferred<void, HostUnavailable>, reached?: Deferred.Deferred<void>) =>
  (sessions: HostConnection["sessions"]): HostConnection["sessions"] => ({
    ...sessions,
    events: (handle, from) =>
      Stream.suspend(() => {
        let held = false;
        return sessions.events(handle, from).pipe(
          Stream.mapEffect((next) =>
            Effect.gen(function* () {
              if (held) {
                if (reached !== undefined) yield* Deferred.succeed(reached, undefined);
                yield* Deferred.await(gate);
              }
              held ||= next.event.type === "chunk" && next.event.chunk.type === "text-end";
              return next;
            }),
          ),
        );
      }),
  });

describe("a reply said again to the next Gram", () => {
  it.live.each([
    ["the turn", "first"],
    ["the reply", "last"],
  ] as const)(
    "keeps what a reply says after a steer, and before it, over restarts, when %s starts first",
    ([, running]) =>
      Effect.gen(function* () {
        const { run, started } = yield* setUp;
        let before: GramUIMessage | undefined;
        const { threadId, session } = yield* run(
          Effect.gen(function* () {
            const first = yield* started;
            yield* first.session.emit(
              ...(running === "first" ? [RUNNING, STARTS] : [STARTS, RUNNING]),
              ...saidIn(REPLY, "t1", "one"),
            );
            yield* untilSaid(first.threadId, "one");
            yield* steered(first.threadId, "steer A");
            yield* first.session.emit(...saidIn(REPLY, "t2", "two"));
            yield* untilSaid(first.threadId, "two");
            yield* steered(first.threadId, "steer B");
            yield* first.session.emit(...ran("call-1"));
            yield* eventually(
              "the call ran",
              lastReply(first.threadId).pipe(
                Effect.map(({ parts }) => parts.some((part) => part.type === "tool-Bash")),
              ),
            );
            const runtimes = yield* ThreadRuntimes;
            yield* runtimes.emitChunk(first.threadId, chart);
            yield* runtimes.emitChunk(first.threadId, chart);
            yield* runtimes.emitChunk(first.threadId, chapter("Building"));
            yield* first.session.emit(...saidIn(REPLY, "t3", "three"));
            yield* untilSaid(first.threadId, "three");
            before = yield* lastReply(first.threadId);
            return first;
          }),
        );
        yield* session.emit(...saidIn(REPLY, "t4", "four"));
        yield* run(
          Effect.gen(function* () {
            yield* untilSaid(threadId, "four");
            expect(yield* texts(threadId)).toEqual(transcript("four"));
            const { id, metadata, parts } = yield* lastReply(threadId);
            expect(before?.parts.map((part) => part.type)).toContain("file");
            expect(parts.slice(0, before?.parts.length)).toEqual(before?.parts);
            expect(before?.metadata?.toolTimes?.["call-1"]?.endedAt).toBeTypeOf("number");
            expect({ id, at: metadata?.createdAt, times: metadata?.toolTimes }).toEqual({
              id: before?.id,
              at: before?.metadata?.createdAt,
              times: before?.metadata?.toolTimes,
            });
          }),
        );
        yield* run(
          Effect.gen(function* () {
            yield* session.emit(
              ...saidIn(REPLY, "t5", "five"),
              { type: "chunk", messageId: REPLY, chunk: { type: "finish" } },
              { type: "turnEnd", reason: "completed" },
              { type: "status", status: "idle" },
            );
            yield* turnsEnded(threadId, 1);
            expect(yield* texts(threadId)).toEqual(transcript("four", "five"));
            const ended = yield* lastReply(threadId);
            expect(ended.metadata?.turnEnd).toBeDefined();
            expect(ended.parts.slice(0, before?.parts.length)).toEqual(before?.parts);
          }),
        );
      }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
    60_000,
  );

  /** A reply with cards and a call under way, then a Gram that hears only its first part again. */
  const cutShort = Effect.gen(function* () {
    const { run, started } = yield* setUp;
    const first = yield* run(
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const { threadId, session } = yield* started;
        yield* session.emit(RUNNING, STARTS, ...saidIn(REPLY, "t1", "one"));
        yield* untilSaid(threadId, "one");
        yield* runtimes.emitChunk(threadId, chart);
        yield* session.emit(...saidIn(REPLY, "t2", "two"));
        yield* untilSaid(threadId, "two");
        yield* runtimes.emitChunk(threadId, chart);
        yield* runtimes.emitChunk(threadId, chapter("offered"));
        yield* session.emit(calls("call-1"));
        yield* eventually(
          "the call under way",
          runtimes
            .liveMessages(threadId)
            .pipe(Effect.map((live) => told(live[0]).includes("input-available"))),
        );
        return { threadId, session };
      }),
    );
    const part = <A, E>(
      f: Effect.Effect<A, E, ThreadRuntimes | ThreadStore>,
      gate: Deferred.Deferred<void, HostUnavailable>,
    ) =>
      run(
        Effect.gen(function* () {
          const runtimes = yield* ThreadRuntimes;
          yield* eventually(
            "the first part heard again",
            runtimes
              .liveMessages(first.threadId)
              .pipe(Effect.map((live) => told(live[0]).join() === "one,chart")),
          );
          return yield* f;
        }),
        heldAfterText(gate),
      );
    return { ...first, run, part };
  });
  const whole = ["one", "chart", "two", "chart", "offered", "input-available"];

  it.live(
    "keeps a stored reply whole when Gram stops again before it heard it all again",
    () =>
      Effect.gen(function* () {
        const { threadId, session, run, part } = yield* cutShort;
        const stored = Effect.flatMap(ThreadStore, (store) => store.getMessage(threadId, REPLY));
        yield* part(
          Effect.gen(function* () {
            const runtimes = yield* ThreadRuntimes;
            expect(told(yield* stored)).toEqual(whole);
            yield* runtimes.updateDataPart(threadId, REPLY, chapter("accepted"));
            yield* runtimes.emitChunk(threadId, { ...chapter("new"), id: "chapter-2" });
          }),
          yield* Deferred.make<void, HostUnavailable>(),
        );
        yield* session.emit(...saidIn(REPLY, "t3", "three"));
        yield* run(
          Effect.gen(function* () {
            yield* untilSaid(threadId, "three");
            expect(told(yield* lastReply(threadId))).toEqual([
              "one",
              "chart",
              "two",
              "chart",
              "accepted",
              "input-available",
              "new",
              "three",
            ]);
          }),
        );
      }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
    60_000,
  );

  it.live(
    "keeps a stored reply whole, its call ended, when its session is lost before that",
    () =>
      Effect.gen(function* () {
        const { threadId, part } = yield* cutShort;
        const gate = yield* Deferred.make<void, HostUnavailable>();
        const ended = yield* part(
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            yield* Deferred.fail(
              gate,
              new HostUnavailable({ hostId: LOCAL_HOST_ID, message: "gone" }),
            );
            yield* turnsEnded(threadId, 1);
            return yield* store.getMessage(threadId, REPLY);
          }),
          gate,
        );
        expect(told(ended).slice(0, 5)).toEqual(whole.slice(0, 5));
        expect(ended?.metadata?.turnEnd).toBeDefined();
      }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
    60_000,
  );

  it.live(
    "keeps what a stored reply said above a steer sent while it is heard again",
    () =>
      Effect.gen(function* () {
        const { threadId, session, part } = yield* cutShort;
        const gate = yield* Deferred.make<void, HostUnavailable>();
        const messages = yield* part(
          Effect.gen(function* () {
            yield* steered(threadId, "steer");
            yield* session.emit(
              {
                type: "chunk",
                messageId: REPLY,
                chunk: { type: "tool-output-available", toolCallId: "call-1", output: "done" },
              },
              ...saidIn(REPLY, "t3", "three"),
            );
            yield* Deferred.succeed(gate, undefined);
            yield* untilSaid(threadId, "three");
            return yield* shown(threadId);
          }),
          gate,
        );
        expect(messages.slice(1).map(told)).toEqual([
          ["one", "chart", "two", "chart", "offered", "output-available"],
          ["steer"],
          ["three"],
        ]);
        expect(session.steered).toHaveLength(1);
      }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
    60_000,
  );

  it.live.each([
    ["is said on", true],
    ["is lost", false],
  ] as const)(
    "knows the latest reply before the agent comes to it again, when the turn %s",
    ([, goesOn]) =>
      Effect.gen(function* () {
        const { run, started } = yield* setUp;
        const { threadId, session } = yield* run(
          Effect.gen(function* () {
            const first = yield* started;
            yield* first.session.emit(RUNNING, STARTS, ...saidIn(REPLY, "t1", "one"));
            yield* untilSaid(first.threadId, "one");
            yield* steered(first.threadId, "steer A");
            yield* first.session.emit(...saidIn(REPLY, "t2", "two"));
            yield* untilSaid(first.threadId, "two");
            return first;
          }),
        );
        const gate = yield* Deferred.make<void, HostUnavailable>();
        const reached = yield* Deferred.make<void>();
        const messages = yield* run(
          Effect.gen(function* () {
            const runtimes = yield* ThreadRuntimes;
            yield* Deferred.await(reached);
            yield* runtimes.emitChunk(threadId, chart);
            if (goesOn) {
              yield* steered(threadId, "steer B");
              yield* session.emit(...saidIn(REPLY, "t3", "three"));
              yield* Deferred.succeed(gate, undefined);
              yield* untilSaid(threadId, "three");
            } else {
              yield* Deferred.fail(
                gate,
                new HostUnavailable({ hostId: LOCAL_HOST_ID, message: "gone" }),
              );
              yield* turnsEnded(threadId, 1);
            }
            return yield* shown(threadId);
          }),
          heldAfterText(gate, reached),
        );
        expect(messages.slice(1, 6).map(told)).toEqual([
          ["one"],
          ["steer A"],
          ["two", "chart"],
          ...(goesOn ? [["steer B"], ["three"]] : []),
        ]);
        if (!goesOn) expect(messages[3]?.metadata?.turnEnd).toBeDefined();
      }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
    60_000,
  );

  it.live(
    "keeps what a subagent says after Gram restarts",
    () =>
      Effect.gen(function* () {
        const { run, started } = yield* setUp;
        const lane = MessageId.make("lane-1");
        const laneSays = (threadId: ThreadId, ...all: string[]) =>
          eventually(
            `the subagent said ${all.join(", ")}`,
            Effect.gen(function* () {
              const parts = (yield* shown(threadId)).find(({ id }) => id === lane)?.parts ?? [];
              const heard = parts.flatMap((part) => (part.type === "text" ? [part.text] : []));
              return heard.join() === all.join() || undefined;
            }),
          );
        const { threadId, session } = yield* run(
          Effect.gen(function* () {
            const first = yield* started;
            yield* first.session.emit(
              { type: "status", status: "running" },
              { type: "chunk", messageId: REPLY, chunk: replyStart(REPLY) },
              {
                type: "chunk",
                messageId: REPLY,
                chunk: {
                  type: "tool-input-available",
                  toolCallId: "task-1",
                  toolName: "Task",
                  input: {},
                },
              },
              {
                type: "chunk",
                messageId: lane,
                chunk: { type: "start", messageMetadata: { parentToolUseId: "task-1" } },
              },
              ...saidIn(lane, "s1", "looking"),
            );
            yield* laneSays(first.threadId, "looking");
            return first;
          }),
        );
        yield* session.emit(...saidIn(lane, "s2", "found it"));
        yield* run(laneSays(threadId, "looking", "found it"));
      }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
    60_000,
  );
});

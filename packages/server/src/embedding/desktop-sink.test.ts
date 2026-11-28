// A desktop app signed in to a hosted server sends it what waits on the person, and nothing else:
// asks go through the app with the person's sign-in, never threads, statuses, usage or messages.
// Off, or signed in nowhere that takes them, nothing is sent; offline, they wait and go later.

import { describe, expect, it } from "@effect/vitest";
import type { AsksTarget, Settings, SinkBatch, Thread, ThreadId } from "@gram/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { DesktopAsksPortShape } from "./desktop-asks-port.ts";
import { makeDesktopSink } from "./desktop-sink.ts";

const threadId = "thread-d" as ThreadId;
const thread = {
  id: threadId,
  title: "secret plans",
  model: { agent: "claude", model: "opus" },
} as unknown as Thread;
const acme: AsksTarget = {
  origin: "https://hosted.example",
  server: "Hosted",
  workspaceId: "ws-1",
  workspace: "One",
};

const eventually = <A>(label: string, check: () => A | undefined | false) =>
  Effect.gen(function* () {
    for (let i = 0; i < 1000; i++) {
      const value = check();
      if (value !== undefined && value !== false) return value;
      yield* Effect.sleep("5 millis");
    }
    return yield* Effect.die(new Error(`timed out waiting for ${label}`));
  });

const world = (options: { target?: AsksTarget | undefined; hostedAsks?: boolean } = {}) => {
  const state = {
    target: "target" in options ? options.target : acme,
    offline: false,
    settings: {
      experimental: {
        embedding: true,
        ...(options.hostedAsks === undefined ? {} : { hostedAsks: options.hostedAsks }),
      },
    } as unknown as Settings,
  };
  const sent: Array<{ origin: string; workspaceId: string; batch: SinkBatch }> = [];
  const held = new Map<string, number>();
  const port: DesktopAsksPortShape = {
    available: true,
    target: () => Effect.sync(() => state.target),
    send: (origin, workspaceId, raw) =>
      Effect.sync(() => {
        if (state.offline) return { ok: false as const, why: "The server didn't answer." };
        const batch = raw as SinkBatch;
        sent.push({ origin, workspaceId, batch });
        const ack = batch.events.at(-1)!.seq;
        held.set(batch.source, ack);
        return { ok: true as const, ack };
      }),
  };
  const store = {
    getSettings: Effect.sync(() => state.settings),
    listThreads: Effect.succeed([thread]),
  } as unknown as ThreadStoreShape;
  return { state, sent, port, store };
};

const start = (w: ReturnType<typeof world>) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<never>();
    const sink = yield* makeDesktopSink(
      w.port,
      w.store,
      {},
      {
        file: ":memory:",
        events: Stream.fromQueue(events),
        recheck: Duration.millis(5),
        retryBase: Duration.millis(5),
        retryMax: Duration.millis(20),
      },
    );
    return { sink };
  });

const typesOf = (sent: ReturnType<typeof world>["sent"]) =>
  sent.flatMap(({ batch }) => batch.events.map((event) => event.type));

describe("the desktop's sink", () => {
  it.live("sends asks alone: never a thread, its status, its usage or its messages", () =>
    Effect.gen(function* () {
      const w = world();
      const { sink } = yield* start(w);
      yield* sink.record({ type: "thread.upsert", threadId, data: { id: threadId, title: "x" } });
      yield* sink.record({
        type: "thread.status",
        threadId,
        data: { id: threadId, status: "idle" },
      });
      yield* sink.record({ type: "usage", threadId, data: { inputTokens: 1, outputTokens: 1 } });
      yield* sink.record({
        type: "message",
        threadId,
        data: { id: "m1", role: "user", message: { parts: [{ type: "text", text: "secret" }] } },
      });
      yield* sink.record({
        type: "ask.opened",
        threadId,
        data: { id: "wt:thread-d:w-1", kind: "wait", wait: "review", shown: "r0", title: "PR" },
      });
      yield* eventually("the ask", () => typesOf(w.sent).includes("ask.opened"));
      expect(typesOf(w.sent)).toEqual(["sink.started", "ask.opened"]);
      // The start says what is open, and nothing of the threads it would list to a deployment.
      const started = w.sent[0]!.batch.events[0]!;
      expect(started.data).toEqual({ openAsks: [], restarted: true });
      expect(JSON.stringify(w.sent)).not.toContain("secret");
      expect(
        w.sent.every((each) => each.origin === acme.origin && each.workspaceId === "ws-1"),
      ).toBe(true);
    }),
  );

  it.live("sends nothing while turned off, or signed in nowhere that takes asks", () =>
    Effect.gen(function* () {
      for (const w of [world({ hostedAsks: false }), world({ target: undefined })]) {
        const { sink } = yield* start(w);
        yield* sink.record({
          type: "ask.opened",
          threadId,
          data: { id: "wt:thread-d:w-2", kind: "wait", wait: "action", shown: "r0", title: "Do" },
        });
        yield* Effect.sleep("100 millis");
        expect(w.sent).toEqual([]);
      }
    }),
  );

  it.live("keeps what it couldn't send while offline, and sends it once the server answers", () =>
    Effect.gen(function* () {
      const w = world();
      const { sink } = yield* start(w);
      yield* eventually("the start", () => w.sent.length > 0);
      w.state.offline = true;
      yield* sink.record({
        type: "ask.opened",
        threadId,
        data: { id: "wt:thread-d:w-3", kind: "wait", wait: "decision", shown: "r0", title: "Pick" },
      });
      yield* Effect.sleep("60 millis");
      expect(typesOf(w.sent)).toEqual(["sink.started"]);
      w.state.offline = false;
      yield* eventually("the ask after", () => typesOf(w.sent).includes("ask.opened"));
    }),
  );

  it.live("starts afresh for another workspace, so it opens with what is open", () =>
    Effect.gen(function* () {
      const w = world();
      yield* start(w);
      yield* eventually("the start", () => w.sent.length > 0);
      w.state.target = { ...acme, workspaceId: "ws-2", workspace: "Two" };
      const moved = yield* eventually("a start in the new workspace", () =>
        w.sent.find(
          (each) => each.workspaceId === "ws-2" && each.batch.events[0]?.type === "sink.started",
        ),
      );
      expect(moved.batch.events[0]!.seq).toBe(1);
      expect(moved.batch.source).not.toBe(w.sent[0]!.batch.source);
    }),
  );
});

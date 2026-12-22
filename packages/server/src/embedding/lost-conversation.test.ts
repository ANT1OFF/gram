import { expect, it } from "@effect/vitest";
import type { GramUIMessage, ThreadId } from "@gram/contracts";
import type { SinkBatch, SinkEvent } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import {
  endpoint,
  eventually,
  serverLayer,
  sentTurnEnd,
  setHosted,
  startThread,
} from "./acceptance-harness.ts";

// A server that comes back with its threads and without the agent's own files, as when only the
// database was restored: what it sends on must say that the agent's conversation wasn't found.

it.live("a receiver is sent the mark that the agent's conversation wasn't found, once", () =>
  Effect.gen(function* () {
    const held: Array<SinkEvent> = [];
    const to = yield* endpoint<SinkBatch>((batch) => {
      held.push(...batch.events);
      return { json: { ack: batch.events.at(-1)!.seq } };
    });
    const dir = yield* Effect.acquireRelease(
      Effect.sync(() => mkdtempSync(join(tmpdir(), "gram-lost-"))),
      (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
    );
    const server = () => serverLayer(undefined, to.url, true, dir);
    const answered = (threadId: ThreadId, count: number) =>
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const last = yield* eventually(
          "the turn to end",
          store
            .listMessages(threadId)
            .pipe(
              Effect.map((messages) =>
                messages.filter((each) => each.metadata?.turnEnd !== undefined).length === count
                  ? messages.at(-1)
                  : undefined,
              ),
            ),
        );
        yield* sentTurnEnd({ held }, last.id);
      });

    const thread = yield* Effect.gen(function* () {
      yield* setHosted(true);
      const started = yield* startThread("remember the word heron");
      yield* answered(started.id, 1);
      return started;
    }).pipe(Effect.provide(server()));
    const before = held.length;

    yield* Effect.gen(function* () {
      const fake = yield* FakeAgentControl;
      const runtimes = yield* ThreadRuntimes;
      yield* fake.setResumeNeedsTranscript(true);
      yield* runtimes.send(thread.id, { text: "which word?" });
      yield* answered(thread.id, 2);
      const session = yield* fake.latest(thread.id);
      expect(session.sent).toHaveLength(1);
      expect(session.sent[0]!.text).toContain("heron");
    }).pipe(Effect.provide(server()));

    const marks = held
      .slice(before)
      .flatMap((event) =>
        event.type === "message"
          ? (event.data["message"] as GramUIMessage).parts.flatMap((part) =>
              part.type === "data-session-restart" ? [{ in: event.data["id"], ...part.data }] : [],
            )
          : [],
      );
    expect(new Set(marks.map((mark) => mark.in)).size).toBe(1);
    expect(marks[0]).toMatchObject({ conversationLost: "rebuilt" });
  }),
);

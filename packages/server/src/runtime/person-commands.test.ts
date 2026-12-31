// A command a person sends through an embedding host, whose messages carry their name: the agent
// runs one only where the message starts with it.

import { expect, it } from "@effect/vitest";
import { stopNote } from "@gram/agents";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { FakeAgentControl } from "./fake-agent.ts";
import { RuntimeTestLayer, waitFor } from "./test-harness.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

const from = (text: string) => ({ text, writtenBy: "Ada" });

it.effect("reaches an agent that was still starting, once it has said which it takes", () =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const control = yield* FakeAgentControl;
    control.commands.push({ name: "compact", description: "" });
    yield* control.setOpenDelay("50 millis");
    const thread = yield* runtimes.create({
      projectRoot: "/work/repo",
      checkout: { kind: "main", path: "/work/repo" },
    });
    yield* runtimes.send(thread.id, from("/compact"));
    expect((yield* runtimes.snapshot)[0]?.identity).toBeUndefined();
    yield* TestClock.adjust("50 millis");
    const session = yield* control.latest(thread.id);
    yield* waitFor(
      "the command sent",
      Effect.sync(() => session.sent.length === 1),
    );
    expect(session.sent[0]!.text).toBe("/compact");
  }).pipe(Effect.provide(RuntimeTestLayer)),
);

it.effect("reaches the agent as it was written, sent or steered", () =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const control = yield* FakeAgentControl;
    const thread = yield* runtimes.create({
      projectRoot: "/work/repo",
      checkout: { kind: "main", path: "/work/repo" },
    });
    const session = yield* control.latest(thread.id);
    yield* session.emit({
      type: "identity",
      agentSessionId: "with-commands",
      model: "fake",
      tools: [],
      commands: [{ name: "compact", description: "" }],
    });
    yield* waitFor(
      "the commands",
      Effect.map(runtimes.snapshot, ([summary]) => summary?.identity?.commands.length === 1),
    );
    yield* runtimes.send(thread.id, from("/compact keep the plan"));
    yield* waitFor(
      "the command sent",
      Effect.sync(() => session.sent.length === 1),
    );
    expect(session.sent[0]!.text).toBe("/compact keep the plan");
    yield* runtimes.steer(thread.id, from("/compact"));
    yield* runtimes.steer(thread.id, from("/tmp is full"));
    expect(session.steered.map(({ text }) => text)).toEqual([
      "/compact",
      "[Written by Ada.]\n/tmp is full",
    ]);
  }).pipe(Effect.provide(RuntimeTestLayer)),
);

it.effect("goes without the notes waiting for the agent, which words after a slash carry", () =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const control = yield* FakeAgentControl;
    control.commands.push({ name: "compact", description: "" });
    const thread = yield* runtimes.create({
      projectRoot: "/work/repo",
      checkout: { kind: "main", path: "/work/repo" },
    });
    const first = yield* control.latest(thread.id);
    yield* runtimes.send(thread.id, { text: "a long one" });
    yield* waitFor(
      "the first send",
      Effect.sync(() => first.sent.length === 1),
    );
    const by = { kind: "thread", title: "Lead", orchestrator: true } as const;
    yield* runtimes.restartSession(thread.id, "interrupt", by);
    const second = yield* waitFor(
      "the restart",
      Effect.sync(() => control.sessions.length === 2 && control.sessions[1]),
    );
    const sent = (text: string, count: number) =>
      runtimes.send(thread.id, { text }).pipe(
        Effect.andThen(
          waitFor(
            text,
            Effect.sync(() => second.sent.length === count),
          ),
        ),
      );
    yield* sent("/compact", 1);
    yield* second.completeTurn();
    yield* sent("/tmp is full", 2);
    expect(second.sent.map(({ text }) => text)).toEqual([
      "/compact",
      `${stopNote({ ...by, why: "restarting your session" })}\n/tmp is full`,
    ]);
  }).pipe(Effect.provide(RuntimeTestLayer)),
);

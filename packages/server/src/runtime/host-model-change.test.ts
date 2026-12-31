import { describe, expect, it } from "@effect/vitest";
import type { ModelRef } from "@gram/contracts";
import { HostFailed } from "@gram/contracts/host";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import type { HostSessionsConnection } from "../host/protocol.ts";
import { scriptedAgent, THREAD } from "../host/sessions.testing.ts";
import { agentHostOnMachine } from "./host-agent-sessions.ts";
import { modelOnHost } from "./model-on-host.ts";
import { isUndelivered } from "./undelivered.ts";

const opus: ModelRef = { agent: "claude", model: "opus" };
const sonnet: ModelRef = { agent: "claude", model: "sonnet" };

const openSession = Effect.gen(function* () {
  const inServer = yield* scriptedAgent("claude", "server");
  const calls: Array<string> = [];
  const machine = { away: false, refuses: false };
  const reach = (call: string) =>
    Effect.suspend(() => {
      if (machine.away) return Effect.fail(new HostFailed({ message: "away" }));
      calls.push(call);
      return Effect.void;
    });
  const connection = {
    open: () => Effect.succeed({}),
    events: () => Stream.never,
    connectorsSeen: () => Stream.empty,
    ack: () => Effect.void,
    close: () => Effect.void,
    interrupt: () => Effect.void,
    processId: () => Effect.succeed(undefined),
    setModel: (_: string, model: ModelRef) =>
      machine.refuses && !machine.away
        ? Effect.die(new Error("no such model"))
        : reach(`model ${model.model}`),
    steer: (_: string, input: { readonly text: string }) => reach(`steer ${input.text}`),
    send: (_: string, input: { readonly text: string }) => reach(`send ${input.text}`),
  } as unknown as HostSessionsConnection;
  const agent = agentHostOnMachine(
    connection,
    () => false,
    inServer.host,
    "box",
    () => "http://127.0.0.1:1",
  );
  const session = yield* agent.open({ threadId: THREAD, cwd: "/work" });
  return { session, calls, machine };
});

const kept = (exit: Exit.Exit<void>) =>
  Exit.isFailure(exit) && isUndelivered(Cause.squash(exit.cause));

describe("a model changed while the session's machine is away", () => {
  it.effect("is taken, and set before the next message", () =>
    Effect.gen(function* () {
      const { session, calls, machine } = yield* openSession;
      machine.away = true;
      yield* session.setModel(opus);
      yield* session.setModel(sonnet);
      expect(calls).toEqual([]);
      machine.away = false;
      yield* session.send({ text: "one" });
      yield* session.send({ text: "two" });
      expect(calls).toEqual(["model sonnet", "send one", "send two"]);
    }).pipe(Effect.scoped),
  );

  it.effect("holds a message until its machine is back, then runs it on the new model", () =>
    Effect.gen(function* () {
      const { session, calls, machine } = yield* openSession;
      machine.away = true;
      yield* session.setModel(opus);
      const sending = yield* Effect.forkScoped(session.send({ text: "one" }));
      yield* TestClock.adjust("40 seconds");
      expect(calls).toEqual([]);
      machine.away = false;
      yield* TestClock.adjust("2 seconds");
      yield* Fiber.join(sending);
      expect(calls).toEqual(["model opus", "send one"]);
    }).pipe(Effect.scoped),
  );

  it.effect("hands a message back when the machine stays away or refuses the model", () =>
    Effect.gen(function* () {
      const { session, calls, machine } = yield* openSession;
      machine.away = true;
      yield* session.setModel(opus);
      const sending = yield* Effect.forkScoped(Effect.exit(session.send({ text: "one" })));
      yield* TestClock.adjust("3 minutes");
      expect(kept(yield* Fiber.join(sending))).toBe(true);
      machine.away = false;
      machine.refuses = true;
      expect(kept(yield* Effect.exit(session.send({ text: "one" })))).toBe(true);
      expect(calls).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("is set before a steer", () =>
    Effect.gen(function* () {
      const { session, calls, machine } = yield* openSession;
      machine.away = true;
      yield* session.setModel(opus);
      machine.away = false;
      yield* session.steer({ text: "also" });
      expect(calls).toEqual(["model opus", "steer also"]);
    }).pipe(Effect.scoped),
  );

  it.effect("is set on a session taken up again, which may have missed it", () =>
    Effect.gen(function* () {
      const calls: Array<string> = [];
      const model = yield* modelOnHost(
        (wanted) => Effect.sync(() => void calls.push(wanted.model)),
        sonnet,
      );
      yield* model.settled;
      yield* model.settled;
      expect(calls).toEqual(["sonnet"]);
    }),
  );

  it.effect("is set once when the machine is there", () =>
    Effect.gen(function* () {
      const { session, calls } = yield* openSession;
      yield* session.setModel(opus);
      yield* session.send({ text: "one" });
      expect(calls).toEqual(["model opus", "send one"]);
    }).pipe(Effect.scoped),
  );
});

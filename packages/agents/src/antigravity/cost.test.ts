import { MessageId, ThreadId, type AgentEvent } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vitest";

import type { AcpConnection, AcpHandlers, StartAcpAgent } from "../acp/connection.ts";
import { makeGrokMapper } from "../grok/mapper.ts";
import { makeAntigravityHost } from "./session.ts";

const SESSION = "agy-session";

const cost = (amount: unknown, currency = "USD") => ({
  sessionUpdate: "usage_update",
  used: 100,
  size: 1000,
  cost: { amount, currency },
});

interface Script {
  /** Totals the agent reports while it reopens the session. */
  readonly onOpen?: ReadonlyArray<number>;
  /** Each prompt's reports, in order. */
  readonly turns: ReadonlyArray<ReadonlyArray<Record<string, unknown>>>;
  /** Reports the agent sends once each prompt has returned, before the next. */
  readonly after?: ReadonlyArray<ReadonlyArray<Record<string, unknown>>>;
  /** The prompt's answer carries no token usage. */
  readonly noTokens?: boolean;
}

/** A stand-in `agy acp` that reports its cumulative cost as `script` says. */
const fakeAgent = (script: Script) => {
  let handlers: AcpHandlers | undefined;
  let prompts = 0;
  const send = (update: Record<string, unknown>) =>
    handlers!.notification("session/update", { sessionId: SESSION, update });
  const start = (input: StartAcpAgent): AcpConnection => {
    handlers = input.handlers;
    return {
      request: async (method) => {
        switch (method) {
          case "initialize":
            return { agentCapabilities: { sessionCapabilities: { resume: {} } } };
          case "session/new":
            return { sessionId: SESSION };
          case "session/resume":
            for (const amount of script.onOpen ?? []) send(cost(amount));
            return {};
          case "session/prompt": {
            const i = prompts++;
            for (const update of script.turns[i] ?? []) send(update);
            return script.noTokens === true
              ? { stopReason: "end_turn" }
              : { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 2 } };
          }
          default:
            return {};
        }
      },
      notify: () => {},
      ended: new Promise(() => {}),
      pid: 1,
      stop: async () => {},
    };
  };
  return { start, late: (i: number) => (script.after?.[i] ?? []).forEach(send) };
};

/** The cost each turn's usage reports, `undefined` for a turn that reports none. */
const costs = (script: Script, resumeId?: string) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const agent = fakeAgent(script);
        const host = yield* makeAntigravityHost({
          binary: Effect.succeed("agy"),
          env: Effect.succeed({}),
          start: agent.start,
          newMessageId: () => MessageId.make("m1"),
        });
        const session = yield* host.open({
          threadId: ThreadId.make("t"),
          cwd: "/work",
          permissionMode: "default",
          ...(resumeId === undefined ? {} : { resumeId }),
        });
        const events = yield* Queue.unbounded<AgentEvent>();
        yield* Stream.runForEach(session.events, (event) => Queue.offer(events, event)).pipe(
          Effect.forkScoped,
        );
        const seen: Array<number | undefined> = [];
        for (let i = 0; i < script.turns.length; i++) {
          yield* session.send({ text: "go" });
          let usage: number | undefined;
          for (;;) {
            const event = yield* Queue.take(events);
            if (event.type === "usage") usage = event.costUsd;
            if (event.type === "turnEnd") break;
          }
          seen.push(usage);
          agent.late(i);
        }
        return seen;
      }),
    ),
  );

const cents = (seen: ReadonlyArray<number | undefined>) =>
  seen.map((usd) => (usd === undefined ? usd : Math.round(usd * 100)));

describe("Antigravity's cumulative cost", () => {
  it("prices a new session by its running total, never adding totals up", async () => {
    expect(cents(await costs({ turns: [[cost(0.1), cost(0.25)], [], [cost(0.4)]] }))).toEqual([
      25, 25, 40,
    ]);
  });

  it("drops a total that goes down, an unread amount and another currency", async () => {
    const turns = [
      [cost(0.25)],
      [cost(0.2), cost(-1), cost(Number.NaN), cost("0.9"), cost(2e6), cost(0.9, "EUR")],
      [cost(0.3)],
    ];
    expect(cents(await costs({ turns }))).toEqual([25, 25, 30]);
  });

  it("counts a reopened session from the total it reported while reopening", async () => {
    const turns = [[cost(0.4)], [cost(0.5)]];
    expect(cents(await costs({ onOpen: [0.1, 0.25], turns }, SESSION))).toEqual([15, 25]);
  });

  it("counts a reopened session that reported nothing while reopening from its first total", async () => {
    expect(cents(await costs({ turns: [[cost(0.4)], [cost(0.5)]] }, SESSION))).toEqual([0, 10]);
  });

  it("counts a total reported after its turn ended with the next turn, once", async () => {
    const turns = [[cost(0.1)], [], []];
    expect(cents(await costs({ turns, after: [[cost(0.15)]] }))).toEqual([10, 15, 15]);
  });
});

describe("Antigravity's cumulative cost without token usage", () => {
  it("reports a turn's new price on its own, and nothing for a turn that moved none", async () => {
    const turns = [[cost(0.1)], [], [cost(0.2)]];
    expect(cents(await costs({ turns, noTokens: true }))).toEqual([10, undefined, 20]);
  });
});

describe("Grok Build's price", () => {
  it("stays its own turn price, whatever cumulative cost it also reports", () => {
    const map = makeGrokMapper({ sessionId: "g", newMessageId: () => MessageId.make("m") });
    const events = [
      ...map.started(),
      ...map.update(cost(1)),
      ...map.update({
        sessionUpdate: "turn_completed",
        usage: { inputTokens: 10, outputTokens: 2, costUsdTicks: 120_000_000 },
      }),
      ...map.ended("end_turn"),
    ];
    expect(events.filter((event) => event.type === "usage")).toMatchObject([{ costUsd: 0.012 }]);
    expect(map.costUsd()).toBe(0.012);
  });
});

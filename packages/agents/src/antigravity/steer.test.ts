import { MessageId, ThreadId, type AgentEvent } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vitest";

import { GEMINI_DIR } from "../testing/antigravity-agent.ts";
import { AcpError, type AcpConnection, type StartAcpAgent } from "../acp/connection.ts";
import type { Json } from "../acp/json.ts";
import { supportsAntigravitySteering } from "./limits.ts";
import {
  ANTIGRAVITY_CAPABILITIES,
  antigravitySteerSupported,
  makeAntigravityHost,
} from "./session.ts";

const initializedWith = (initialized: Json) => {
  const prompts: Array<{
    readonly text: string;
    readonly resolve: (result: Json) => void;
    readonly reject: (error: Error) => void;
  }> = [];
  const firstPrompt = Promise.withResolvers<void>();
  let refuseNextSteer = false;
  const start = (input: StartAcpAgent): AcpConnection => ({
    request: async (method, params) => {
      if (method === "initialize") return initialized;
      if (method === "session/new") {
        return {
          sessionId: "steer-session",
          configOptions: [
            {
              id: "model",
              currentValue: "gemini-4-neon",
              options: [{ value: "gemini-4-neon", name: "Gemini Neon" }],
            },
          ],
        };
      }
      if (method === "session/prompt") {
        const blocks = (params["prompt"] ?? []) as ReadonlyArray<{ readonly text?: string }>;
        const promptText = blocks.map((b) => b.text ?? "").join("\n");
        const deferred = Promise.withResolvers<Json>();
        const entry = { text: promptText, resolve: deferred.resolve, reject: deferred.reject };
        if (prompts.length > 0 && refuseNextSteer) {
          refuseNextSteer = false;
          throw new AcpError(-32603, "prompt is waiting for a permission or question answer");
        }
        const prev = prompts.at(-1);
        prompts.push(entry);
        if (prompts.length === 1) firstPrompt.resolve();
        if (prev !== undefined) {
          prev.resolve({
            stopReason: "end_turn",
            usage: { inputTokens: 50, outputTokens: 10, thoughtTokens: 5 },
          });
          // As agy does, the new prompt's first output follows the old one's answer.
          setImmediate(() =>
            input.handlers.notification("session/update", {
              sessionId: "steer-session",
              update: {
                sessionUpdate: "agent_thought_chunk",
                content: { type: "text", text: `taking: ${promptText}` },
              },
            }),
          );
        }
        return deferred.promise;
      }
      return {};
    },
    notify: () => {},
    ended: new Promise(() => {}),
    pid: 1,
    stop: async () => {},
  });
  return {
    prompts,
    firstPrompt: firstPrompt.promise,
    setRefuseNextSteer: (value: boolean) => {
      refuseNextSteer = value;
    },
    start,
  };
};

describe("Antigravity mid-turn steering", () => {
  it("gates steering support on agy version >= 1.5.0 or explicit ACP capability", () => {
    expect(supportsAntigravitySteering("1.5.0")).toBe(true);
    expect(supportsAntigravitySteering("1.6.1")).toBe(true);
    expect(supportsAntigravitySteering("2.0.0")).toBe(true);
    expect(supportsAntigravitySteering("1.4.9")).toBe(false);
    expect(supportsAntigravitySteering("1.5.0-rc.1")).toBe(false);
    expect(supportsAntigravitySteering("")).toBe(false);

    expect(antigravitySteerSupported({ agentInfo: { version: "1.6.1" } })).toBe(true);
    expect(antigravitySteerSupported({ agentInfo: { version: "1.4.9" } })).toBe(false);
    expect(antigravitySteerSupported({})).toBe(false);
    expect(
      antigravitySteerSupported({
        agentCapabilities: { sessionCapabilities: { steering: {} } },
      }),
    ).toBe(true);
    expect(
      antigravitySteerSupported({
        agentCapabilities: { _meta: { antigravity: { steering: true } } },
      }),
    ).toBe(true);
  });

  it("advertises steer, hands off via concurrent session/prompt, sums usage, and refuses cleanly when blocked", async () => {
    expect(ANTIGRAVITY_CAPABILITIES.steer).toBe(true);
    const peer = initializedWith({
      agentInfo: { name: "Antigravity ACP Server", version: "1.6.1" },
    });
    const events = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const collected: Array<AgentEvent> = [];
          const host = yield* makeAntigravityHost({
            binary: Effect.succeed("/usr/local/bin/agy"),
            env: Effect.succeed({}),
            geminiDir: GEMINI_DIR,
            start: peer.start,
            newMessageId: () => MessageId.make("m1"),
          });
          const session = yield* host.open({
            threadId: ThreadId.make("t"),
            cwd: "/work",
            permissionMode: "default",
          });
          expect(session.capabilities?.steer).toBe(true);
          const turnEnded = yield* Deferred.make<void>();
          const fiber = yield* Stream.runForEach(session.events, (event) =>
            Effect.gen(function* () {
              collected.push(event);
              if (event.type === "turnEnd") yield* Deferred.succeed(turnEnded, undefined);
            }),
          ).pipe(Effect.forkScoped);

          yield* session.send({ text: "initial task" });
          yield* Effect.promise(() => peer.firstPrompt);
          yield* session.steer({ text: "mid-turn steer" });
          expect(peer.prompts.map((p) => p.text)).toEqual(["initial task", "mid-turn steer"]);
          expect(collected.some((e) => e.type === "turnEnd")).toBe(false);

          peer.setRefuseNextSteer(true);
          const refused = yield* Effect.exit(session.steer({ text: "refused steer" }));
          expect(Exit.isFailure(refused)).toBe(true);
          expect(collected.some((e) => e.type === "turnEnd")).toBe(false);

          peer.prompts[1]!.resolve({
            stopReason: "end_turn",
            usage: { inputTokens: 25, outputTokens: 15, cachedReadTokens: 40, thoughtTokens: 10 },
          });
          yield* Deferred.await(turnEnded);
          yield* Fiber.interrupt(fiber);
          return collected;
        }),
      ),
    );
    expect(events.filter((e) => e.type === "turnEnd")).toEqual([
      { type: "turnEnd", reason: "completed" },
    ]);
    expect(events.find((e) => e.type === "usage")).toMatchObject({
      type: "usage",
      tokens: { inputTokens: 75, outputTokens: 25, cacheReadTokens: 40, reasoningTokens: 15 },
    });
  });

  it("narrows steer off and never sends a concurrent prompt on an unsupported agy installation", async () => {
    const peer = initializedWith({
      agentInfo: { name: "Antigravity ACP Server", version: "1.4.9" },
    });
    const events = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const collected: Array<AgentEvent> = [];
          const host = yield* makeAntigravityHost({
            binary: Effect.succeed("/usr/local/bin/agy"),
            env: Effect.succeed({}),
            geminiDir: GEMINI_DIR,
            start: peer.start,
            newMessageId: () => MessageId.make("m1"),
          });
          const session = yield* host.open({
            threadId: ThreadId.make("t"),
            cwd: "/work",
            permissionMode: "default",
          });
          expect(session.capabilities?.steer).toBe(false);
          const turnEnded = yield* Deferred.make<void>();
          const fiber = yield* Stream.runForEach(session.events, (event) =>
            Effect.gen(function* () {
              collected.push(event);
              if (event.type === "turnEnd") yield* Deferred.succeed(turnEnded, undefined);
            }),
          ).pipe(Effect.forkScoped);

          yield* session.send({ text: "initial task" });
          yield* Effect.promise(() => peer.firstPrompt);
          const refused = yield* Effect.exit(session.steer({ text: "should-not-send" }));
          expect(Exit.isFailure(refused)).toBe(true);
          expect(peer.prompts.map((p) => p.text)).toEqual(["initial task"]);

          peer.prompts[0]!.resolve({ stopReason: "end_turn" });
          yield* Deferred.await(turnEnded);
          yield* Fiber.interrupt(fiber);
          return collected;
        }),
      ),
    );
    expect(events.filter((e) => e.type === "turnEnd")).toEqual([
      { type: "turnEnd", reason: "completed" },
    ]);
  });
});

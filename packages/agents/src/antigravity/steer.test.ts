import { MessageId, ThreadId, type AgentEvent } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vitest";

import { AcpError, type AcpConnection } from "../acp/connection.ts";
import type { Json } from "../acp/json.ts";
import { ANTIGRAVITY_CAPABILITIES, makeAntigravityHost } from "./session.ts";

const GEMINI_DIR = "/data/antigravity-owned-home/.gemini";

describe("Antigravity mid-turn steering", () => {
  it("advertises steer, hands off via concurrent session/prompt, sums usage, and refuses cleanly when blocked", async () => {
    expect(ANTIGRAVITY_CAPABILITIES.steer).toBe(true);
    const prompts: Array<{
      readonly text: string;
      readonly resolve: (result: Json) => void;
      readonly reject: (error: Error) => void;
    }> = [];
    const firstPrompt = Promise.withResolvers<void>();
    let refuseNextSteer = false;
    const start = (): AcpConnection => ({
      request: async (method, params) => {
        if (method === "initialize") return {};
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
    const events = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const collected: Array<AgentEvent> = [];
          const host = yield* makeAntigravityHost({
            binary: Effect.succeed("/usr/local/bin/agy"),
            env: Effect.succeed({}),
            geminiDir: GEMINI_DIR,
            start,
            newMessageId: () => MessageId.make("m1"),
          });
          const session = yield* host.open({
            threadId: ThreadId.make("t"),
            cwd: "/work",
            permissionMode: "default",
          });
          const turnEnded = yield* Deferred.make<void>();
          const fiber = yield* Stream.runForEach(session.events, (event) =>
            Effect.gen(function* () {
              collected.push(event);
              if (event.type === "turnEnd") yield* Deferred.succeed(turnEnded, undefined);
            }),
          ).pipe(Effect.forkScoped);

          yield* session.send({ text: "initial task" });
          yield* Effect.promise(() => firstPrompt.promise);
          yield* session.steer({ text: "mid-turn steer" });
          expect(prompts.map((p) => p.text)).toEqual(["initial task", "mid-turn steer"]);
          expect(collected.some((e) => e.type === "turnEnd")).toBe(false);

          refuseNextSteer = true;
          const refused = yield* Effect.exit(session.steer({ text: "refused steer" }));
          expect(Exit.isFailure(refused)).toBe(true);
          expect(collected.some((e) => e.type === "turnEnd")).toBe(false);

          prompts[1]!.resolve({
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
});

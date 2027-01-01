import { MessageId, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vitest";
import { makeAntigravityHost } from "../antigravity/session.ts";
import { makeGrokHost } from "../grok/session.ts";
import { ownedGeminiDir } from "../testing/antigravity-agent.ts";
import type { StartAcpAgent } from "./connection.ts";

describe.each(["antigravity", "grok"] as const)("%s leaving Bypass", (agent) => {
  it.each(["default", "auto"] as const)("asks on the very next request in %s", async (mode) => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const answers: unknown[] = [];
          const start = ({ handlers }: StartAcpAgent) => ({
            request: async (method: string) => {
              if (method === "session/new") return { sessionId: "session" };
              if (method !== "session/prompt") return {};
              const command = `touch /data/${agent}-owned-home/x`;
              answers.push(
                await handlers.request("session/request_permission", {
                  sessionId: "session",
                  toolCall: {
                    toolCallId: `call-${answers.length}`,
                    kind: "execute",
                    rawInput: agent === "grok" ? { command } : { CommandLine: command },
                  },
                  options: [
                    { optionId: "session", kind: "allow_always" },
                    { optionId: "once", kind: "allow_once" },
                    { optionId: "deny", kind: "reject_once" },
                  ],
                }),
              );
              return { stopReason: "end_turn" };
            },
            notify: () => {},
            ended: new Promise<never>(() => {}),
            pid: 1,
            stop: async () => {},
          });
          const config = {
            binary: Effect.succeed("synthetic-acp"),
            env: Effect.succeed({}),
            start,
            newMessageId: () => MessageId.make("m"),
          };
          const host = yield* agent === "antigravity"
            ? makeAntigravityHost({ ...config, geminiDir: ownedGeminiDir() })
            : makeGrokHost({ ...config, homeFolder: "/data/grok-owned-home" });
          const session = yield* host.open({
            threadId: ThreadId.make("t"),
            cwd: "/synthetic-acp-work",
            permissionMode: "bypassPermissions",
          });
          const turn = Effect.gen(function* () {
            let cards = 0;
            yield* session.send({ text: "go" });
            yield* session.events.pipe(
              Stream.takeUntil((event) => event.type === "turnEnd"),
              Stream.runForEach((event) => {
                if (event.type !== "request") return Effect.void;
                cards++;
                return session.respond(event.request.id, {
                  kind: "approval",
                  decision: "deny",
                  scope: "once",
                });
              }),
            );
            return cards;
          });
          expect(yield* turn).toBe(0);
          expect(answers).toEqual([{ outcome: { outcome: "selected", optionId: "once" } }]);
          yield* session.setMode(mode);
          expect(yield* turn).toBe(1);
          expect(answers[1]).toEqual({ outcome: { outcome: "selected", optionId: "deny" } });
        }),
      ),
    );
  });
});

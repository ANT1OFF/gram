import { describe, expect, it } from "@effect/vitest";
import { COMMANDS_NEEDED, MessageId, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { makeAntigravityHost } from "./antigravity/session.ts";
import * as codex from "./codex/session-harness.ts";
import { commandsRefusal, gitRunsNothing, refuseCommands } from "./commands-none.ts";

const asked = { threadId: ThreadId.make("t"), cwd: "/work", commands: "none" } as const;

const start = () => {
  throw new Error("it was started");
};

describe("a session that runs no commands", () => {
  it.effect("is refused by every agent that can't be held to it, before it starts", () =>
    Effect.gen(function* () {
      for (const agent of ["codex", "opencode", "antigravity", "copilot"] as const) {
        expect(commandsRefusal(agent, asked)).toBe(COMMANDS_NEEDED);
        expect(commandsRefusal(agent, {})).toBeUndefined();
        expect((yield* Effect.flip(refuseCommands(agent, asked))).message).toBe(COMMANDS_NEEDED);
      }
      expect(commandsRefusal("claude", asked)).toBeUndefined();
      expect(commandsRefusal("grok", asked)).toBeUndefined();

      const h = codex.harness();
      expect(
        (yield* codex.openSession({ commands: "none" }).pipe(Effect.provide(h.layer), Effect.flip))
          .message,
      ).toBe(COMMANDS_NEEDED);
      const antigravity = yield* makeAntigravityHost({
        binary: Effect.succeed("agy"),
        env: Effect.succeed({}),
        args: Effect.succeed([]),
        start,
        newMessageId: () => MessageId.make("m1"),
      });
      expect((yield* Effect.flip(antigravity.open(asked))).message).toBe(COMMANDS_NEEDED);
    }).pipe(Effect.scoped),
  );

  it("adds git's own settings after those it was given", () => {
    const env = gitRunsNothing({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "a.b" });
    expect(env["GIT_CONFIG_COUNT"]).toBe("4");
    expect(env).not.toHaveProperty("GIT_CONFIG_KEY_0");
    expect(env["GIT_CONFIG_KEY_1"]).toBe("safe.bareRepository");
    expect(gitRunsNothing({})["GIT_CONFIG_COUNT"]).toBe("3");
  });
});

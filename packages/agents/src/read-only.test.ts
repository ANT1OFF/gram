import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { OpenSessionOptions } from "./host.ts";
import * as claude from "./claude/session-harness.ts";
import * as codex from "./codex/session-harness.ts";
import { asReadOnly, READ_ONLY_REFUSAL, READ_ONLY_TOOLS, readOnlyRefusal } from "./read-only.ts";

const mcp = { url: "http://127.0.0.1:1/mcp", headers: { authorization: "Bearer t" } };

describe("asReadOnly", () => {
  const asked: OpenSessionOptions = {
    threadId: "t" as ThreadId,
    cwd: "/work",
    permissionMode: "bypassPermissions",
    audience: "orchestrator",
    browser: true,
    mcp,
  };

  it("leaves any other session as it is", () => {
    expect(asReadOnly(asked)).toBe(asked);
  });

  it("takes away every tool, server and mode the caller gave", () => {
    const o = asReadOnly({ ...asked, readOnly: true });
    expect(o).toMatchObject({
      audience: "plain",
      permissionMode: "default",
      confineWrites: true,
      noBlockingAsk: true,
      browser: false,
    });
    expect(o).not.toHaveProperty("mcp");
  });

  it("is only for the agents that can be held to it", () => {
    expect(readOnlyRefusal("claude")).toBeUndefined();
    expect(readOnlyRefusal("codex")).toBeUndefined();
    expect(readOnlyRefusal("opencode")).toBeUndefined();
    expect(readOnlyRefusal("grok")).toBe(
      "Side chats work with Claude Code, Codex and OpenCode for now.",
    );
  });
});

describe("a read-only Claude session", () => {
  it.effect("has the reading tools alone, and refuses every other call", () =>
    Effect.gen(function* () {
      const h = claude.harness();
      yield* claude
        .openSession({ readOnly: true, permissionMode: "bypassPermissions", mcp })
        .pipe(Effect.provide(h.layer));
      const { options } = claude.query(h);
      expect(options.tools).toEqual([...READ_ONLY_TOOLS]);
      expect(options.permissionMode).toBe("default");
      expect(Object.keys(options.mcpServers ?? {})).toEqual([]);

      const signal = new AbortController().signal;
      const hooks = options.hooks?.PreToolUse?.flatMap((matcher) => matcher.hooks) ?? [];
      const calling = (toolName: string) =>
        Effect.promise(() =>
          Promise.all(
            hooks.map((hook) =>
              hook(
                {
                  hook_event_name: "PreToolUse",
                  tool_name: toolName,
                  tool_input: {},
                  tool_use_id: "x",
                } as never,
                "x",
                { signal },
              ),
            ),
          ),
        ).pipe(Effect.map((answers) => JSON.stringify(answers)));
      for (const tool of ["Write", "Bash", "WebFetch", "Task", "mcp__docs__search"]) {
        const answers = yield* calling(tool);
        expect(answers).toContain('"permissionDecision":"deny"');
        expect(answers).toContain(READ_ONLY_REFUSAL);
        expect(
          yield* Effect.promise(() =>
            options.canUseTool!(tool, {}, { signal, toolUseID: "x", requestId: "r" }),
          ),
        ).toMatchObject({ behavior: "deny" });
      }
      for (const tool of READ_ONLY_TOOLS)
        expect(yield* calling(tool)).not.toContain('"permissionDecision":"deny"');
    }).pipe(Effect.scoped),
  );
});

describe("a read-only Codex session", () => {
  it.effect("keeps what Gram's own Codex home leaves off", () =>
    Effect.gen(function* () {
      const h = codex.harness({ statuses: [] });
      yield* codex
        .openSession({ readOnly: true, codexHome: "owned" })
        .pipe(Effect.provide(h.layer));
      const start = h.calls.find(([method]) => method === "thread/start")?.[1];
      expect(start).toMatchObject({
        config: { features: { shell_snapshot: false, hooks: false, plugins: false, apps: false } },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("runs in Codex's read-only sandbox, whatever mode is set later", () =>
    Effect.gen(function* () {
      const h = codex.harness({ statuses: [] });
      const session = yield* codex
        .openSession({ readOnly: true, permissionMode: "bypassPermissions", mcp })
        .pipe(Effect.provide(h.layer));
      const start = h.calls.find(([method]) => method === "thread/start")?.[1];
      expect(start).toMatchObject({
        sandbox: "read-only",
        approvalPolicy: "never",
        config: {
          web_search: "disabled",
          features: { hooks: false, plugins: false, apps: false },
        },
      });
      yield* session.setMode("bypassPermissions");
      yield* session.send({ text: "why?" });
      const turn = h.calls.find(([method]) => method === "turn/start")?.[1];
      expect(JSON.stringify(turn)).not.toMatch(/danger|workspace-?write|on-request/i);
    }).pipe(Effect.scoped),
  );
});

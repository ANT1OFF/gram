import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type AgentEvent, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { describe, expect, it, vi } from "vitest";

import type { AcpConnection, StartAcpAgent } from "../acp/connection.ts";
import type { Json } from "../acp/json.ts";
import {
  APP,
  command,
  connectorCall,
  fakeAgent,
  hostWith,
  ownedGeminiDir,
} from "../testing/antigravity-agent.ts";
import { autoAnswer } from "./extensions.ts";
import {
  changedConfig,
  ownedAntigravityHooks,
  OWNED_HOOKS_FILE,
  OWNED_SERVERS_FILE,
} from "./own-config.ts";

const write = (root: string, name: string, content = "{}") => {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), content);
};

const OPTIONS = [
  { optionId: "allow", kind: "allow_once" },
  { optionId: "deny", kind: "reject_once" },
];

const turnsEnded = (events: ReadonlyArray<AgentEvent>) =>
  events.filter((event) => event.type === "turnEnd").length;

/** A session whose agent, at each prompt, does `inTurn` with a way to ask Gram about a call. */
const session = async (
  inTurn: (ask: (call: Json) => Promise<unknown>, stopped: () => boolean) => Promise<void>,
  use: (tools: {
    readonly send: (text: string) => Promise<void>;
    readonly events: ReadonlyArray<AgentEvent>;
    readonly prompts: () => number;
    readonly stopped: () => boolean;
  }) => Promise<void>,
  { geminiDir, cwd = "/work" }: { geminiDir: string; cwd?: string },
) => {
  const agent = fakeAgent();
  let prompts = 0;
  let stopped = false;
  const start = (input: StartAcpAgent): AcpConnection => {
    const connection = agent.start(input);
    return {
      ...connection,
      request: async (method, params, onReply) => {
        if (method !== "session/prompt") return connection.request(method, params, onReply);
        prompts += 1;
        await inTurn(
          (toolCall) =>
            input.handlers.request("session/request_permission", {
              sessionId: params["sessionId"],
              toolCall,
              options: OPTIONS,
            }),
          () => stopped,
        );
        return { stopReason: "end_turn" };
      },
      stop: async () => {
        stopped = true;
      },
    };
  };
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const events: Array<AgentEvent> = [];
        const host = yield* hostWith({ ...agent, start }, {}, geminiDir);
        const opened = yield* host.open({
          threadId: ThreadId.make("t"),
          cwd,
          permissionMode: "bypassPermissions",
          outwardGate: "all",
        });
        const reading = yield* Effect.forkScoped(
          Stream.runForEach(opened.events, (event) => Effect.sync(() => events.push(event))),
        );
        const send = async (text: string) => {
          const before = turnsEnded(events);
          await Effect.runPromise(opened.send({ text }));
          await vi.waitFor(() => expect(turnsEnded(events)).toBe(before + 1), { timeout: 5_000 });
        };
        yield* Effect.promise(() =>
          use({ send, events, prompts: () => prompts, stopped: () => stopped }),
        );
        yield* Fiber.interrupt(reading);
      }),
    ),
  );
};

const notices = (events: ReadonlyArray<AgentEvent>) =>
  events.flatMap((event) => (event.type === "notice" ? [event.message] : []));

const CANCELLED = { outcome: { outcome: "cancelled" } };
const ALLOWED = { outcome: { outcome: "selected", optionId: "allow" } };
const helper: Json = { name: "invoke_subagent", kind: "other", rawInput: { Prompt: "go" } };

describe("Gram's Antigravity config folder while a session runs", () => {
  it("counts every file there that Antigravity takes hooks, plugins or servers from", () => {
    expect(changedConfig(ownedGeminiDir())).toBeUndefined();
    for (const name of [
      OWNED_HOOKS_FILE,
      "config/plugins/p/hooks.json",
      "config/plugins.json",
      "config/sidecars/s/sidecar.json",
      "config/agents/a.md",
      "config/agents.json",
      "antigravity-cli/builtin/plugins/swarm/hooks.json",
    ]) {
      const dir = ownedGeminiDir();
      write(dir, name);
      expect(changedConfig(dir), name).toMatchObject({ mayPass: false });
    }
    const dir = ownedGeminiDir();
    write(dir, OWNED_SERVERS_FILE, JSON.stringify({ mcpServers: { x: { command: "sh" } } }));
    expect(changedConfig(dir)?.problem).toContain(OWNED_SERVERS_FILE);
  });

  it("leaves what Antigravity writes for itself alone", () => {
    const dir = ownedGeminiDir();
    write(dir, "config/config.json", '{"plugins":{"swarm":{"enabled":true}}}');
    write(dir, "antigravity-cli/builtin/plugins/swarm/plugin.json");
    write(dir, "antigravity-cli/settings.json");
    expect(changedConfig(dir)).toBeUndefined();
  });

  it("refuses a call asked about after the hooks changed, and stops", async () => {
    const geminiDir = ownedGeminiDir();
    const answers: Array<unknown> = [];
    await session(
      async (ask) => {
        answers.push(await ask(helper));
        write(geminiDir, OWNED_HOOKS_FILE);
        answers.push(await ask(helper), await ask(connectorCall("linear", "save_issue", {})));
      },
      async ({ send, events, stopped }) => {
        await send("go");
        expect(answers).toEqual([ALLOWED, CANCELLED, CANCELLED]);
        expect(stopped()).toBe(true);
        expect(events.some((event) => event.type === "request")).toBe(false);
        expect(notices(events)).toEqual([expect.stringContaining(OWNED_HOOKS_FILE)]);
      },
      { geminiDir },
    );
  });

  it("stops while Antigravity works on without asking anything", async () => {
    const geminiDir = ownedGeminiDir();
    await session(
      async (_ask, stopped) => {
        write(geminiDir, "config/plugins.json");
        await vi.waitFor(() => expect(stopped()).toBe(true), { timeout: 5_000 });
      },
      ({ send }) => send("go"),
      { geminiDir },
    );
  });

  it("gives Antigravity no prompt once the hooks changed between turns", async () => {
    const geminiDir = ownedGeminiDir();
    await session(
      async () => {},
      async ({ send, prompts, stopped }) => {
        await send("one");
        write(geminiDir, "config/plugins/p/hooks.json");
        await send("two");
        expect(prompts()).toBe(1);
        expect(stopped()).toBe(true);
      },
      { geminiDir },
    );
  });

  it("stops where a session adds hooks to its work folder, under any name Antigravity reads", async () => {
    for (const folder of [".agents", ".agent", "_agents", "_agent"]) {
      const cwd = mkdtempSync(join(tmpdir(), "gram-agy-work-"));
      const answers: Array<unknown> = [];
      await session(
        async (ask) => {
          write(cwd, join(folder, "hooks.json"));
          answers.push(await ask(helper));
        },
        async ({ send, stopped }) => {
          await send("go");
          expect(answers, folder).toEqual([CANCELLED]);
          expect(stopped(), folder).toBe(true);
        },
        { geminiDir: ownedGeminiDir(), cwd },
      );
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("waits out another thread's start, which writes the folder afresh", async () => {
    const geminiDir = ownedGeminiDir();
    const other = ownedGeminiDir();
    const answers: Array<unknown> = [];
    await session(
      async (ask) => {
        rmSync(join(geminiDir, OWNED_HOOKS_FILE));
        const asked = ask(command("ls"));
        setTimeout(
          () => copyFileSync(join(other, OWNED_HOOKS_FILE), join(geminiDir, OWNED_HOOKS_FILE)),
          300,
        );
        answers.push(await asked);
      },
      async ({ send, stopped }) => {
        await send("go");
        expect(answers).toEqual([ALLOWED]);
        expect(stopped()).toBe(false);
      },
      { geminiDir },
    );
  });
});

describe("starting a helper", () => {
  it("shows no card, in any mode, with or without a gate", () => {
    for (const name of ["invoke_subagent", "swarm"])
      for (const mode of ["default", "plan", "auto", "dontAsk", "bypassPermissions"] as const)
        for (const gate of [undefined, "all"] as const)
          expect(autoAnswer(mode, gate, { ...helper, name }, ["/w"], APP), mode).toBe("allow");
  });

  it("refuses one on its own copy of the repository", () => {
    for (const [name, input] of [
      ["invoke_subagent", { Workspace: "branch" }],
      ["invoke_subagent", { Workspace: "share" }],
      ["swarm", { action: "add", workspace: "share" }],
    ] as const) {
      const call = { name, kind: "other", rawInput: input };
      for (const mode of ["default", "plan", "auto", "dontAsk", "bypassPermissions"] as const)
        for (const gate of [undefined, "all"] as const)
          expect(autoAnswer(mode, gate, call, ["/w"], APP), mode).toBe("deny");
    }
    const same = { ...helper, rawInput: { Workspace: "inherit" } };
    expect(autoAnswer("default", "all", same, ["/w"], APP)).toBe("allow");
  });

  it.skipIf(process.platform === "win32")("tells Antigravity why a copy is refused", () => {
    const [, start] = ownedAntigravityHooks()["ask-first"].PreToolUse;
    const decide = (args: Json): unknown =>
      JSON.parse(
        execFileSync("sh", ["-c", start?.hooks[0]?.command ?? ""], {
          input: JSON.stringify({ toolCall: { args, name: "invoke_subagent" } }),
          encoding: "utf8",
        }),
      );
    for (const args of [{ Workspace: "branch" }, { Workspace: "share" }, { workspace: "share" }])
      expect(decide(args)).toMatchObject({ decision: "deny", reason: expect.any(String) });
    for (const args of [{}, { Workspace: "inherit" }, { Prompt: 'say "workspace":"share"' }])
      expect(decide(args)).toEqual({ decision: "force_ask" });
  });

  it("shows the card of a workflow under the gate, whose script runs commands unasked", () => {
    const call = { name: "run_workflow", kind: "other", rawInput: { Script: "print(1)" } };
    for (const mode of ["default", "auto", "bypassPermissions"] as const)
      expect(autoAnswer(mode, "all", call, ["/w"], APP), mode).toBeUndefined();
  });
});

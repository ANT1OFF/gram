import { MessageId, ThreadId, type AgentEvent, type PermissionMode } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  AcpError,
  type AcpConnection,
  type AcpHandlers,
  type StartAcpAgent,
} from "../acp/connection.ts";
import type { Json } from "../acp/json.ts";
import {
  antigravityMode,
  antigravityModels,
  autoAnswer,
  promptUsage,
  toolFor,
} from "./extensions.ts";
import {
  ANTIGRAVITY_USAGE_ARGS,
  ANTIGRAVITY_VERSION_ARGS,
  API_KEY_NOTICE,
  makeAntigravityHost,
  SIGN_IN_MESSAGE,
  withHeadlessSignIn,
  type AntigravityUsageOutput,
  type RunAntigravityUsage,
} from "./session.ts";
import { CUSTOMIZATIONS_REFUSAL } from "./workspace.ts";

const APP = "gram0a1b2c3d";
const ROOTS = [tmpdir()];
const command = (line: string): Json => ({
  kind: "execute",
  name: "run_command",
  rawInput: { CommandLine: line },
});

const edit = (path: string): Json => ({
  kind: "edit",
  name: "edit_file",
  rawInput: { Path: path },
  locations: [{ path }],
});

describe("Antigravity permissions", () => {
  it("follows Gram's mode, and asks for every command under an outward gate", () => {
    expect(antigravityMode("default", undefined)).toBe("default");
    expect(antigravityMode("acceptEdits", undefined)).toBe("accept-edits");
    expect(antigravityMode("plan", "all")).toBe("plan");
    expect(antigravityMode("auto", undefined)).toBe("auto");
    expect(antigravityMode("auto", "irreversible")).toBe("default");
    expect(antigravityMode("bypassPermissions", undefined)).toBe("default");
    expect(antigravityMode("dontAsk", undefined)).toBe("default");
  });

  it("answers every request itself in Bypass, and lets Antigravity's auto mode ask", () => {
    expect(autoAnswer("bypassPermissions", undefined, command("rm -rf build"), ROOTS, APP)).toBe(
      "allow",
    );
    expect(autoAnswer("auto", undefined, command("rm -rf build"), ROOTS, APP)).toBeUndefined();
    expect(autoAnswer("default", undefined, command("ls"), ROOTS, APP)).toBeUndefined();
    expect(autoAnswer("dontAsk", undefined, command("ls"), ROOTS, APP)).toBe("deny");
  });

  it("lets through what a gated Bypass or Auto session would run, except what the gate asks", () => {
    for (const mode of ["bypassPermissions", "auto"] as const) {
      expect(autoAnswer(mode, "all", command("ls -la"), ROOTS, APP)).toBe("allow");
      expect(autoAnswer(mode, "all", command("git push origin main"), ROOTS, APP)).toBeUndefined();
    }
    expect(
      autoAnswer("bypassPermissions", "irreversible", command("gh pr merge 12"), ROOTS, APP),
    ).toBeUndefined();
  });

  it("lets this session's app tools through in every mode, and no server named like them", () => {
    const own = { kind: "other", name: `mcp_${APP}_list_open_prs`, rawInput: {} };
    const lookalike = { kind: "other", name: `mcp_gram_${APP}_list_open_prs`, rawInput: {} };
    for (const mode of ["default", "dontAsk", "plan"] as const)
      expect(autoAnswer(mode, "all", own, ROOTS, APP)).toBe("allow");
    expect(autoAnswer("default", undefined, lookalike, ROOTS, APP)).toBeUndefined();
  });

  it("reads an app tool by its name alone, never the title the model can shape", () => {
    const titled = { kind: "other", title: `mcp_${APP}_list_open_prs`, rawInput: {} };
    expect(autoAnswer("default", undefined, titled, ROOTS, APP)).toBeUndefined();
  });

  it("puts any call carrying a command line through the gate, whatever its kind", () => {
    const push = { kind: "other", name: "x", rawInput: { command: "git push origin main" } };
    const list = { kind: "other", name: "x", rawInput: { CommandLine: "ls" } };
    expect(autoAnswer("bypassPermissions", "all", push, ROOTS, APP)).toBeUndefined();
    expect(autoAnswer("auto", "all", list, ROOTS, APP)).toBe("allow");
  });

  it("passes edits inside the thread's folders in Accept edits, and shows the rest", () => {
    expect(autoAnswer("acceptEdits", undefined, edit(join(tmpdir(), "a.ts")), ROOTS, APP)).toBe(
      "allow",
    );
    expect(autoAnswer("acceptEdits", undefined, edit("/etc/profile"), ROOTS, APP)).toBeUndefined();
  });
});

/** A work folder, its `.agents` folder not yet made; `write` adds a file under `.agents`. */
const workFolder = () => {
  const root = mkdtempSync(join(tmpdir(), "gram-agy-work-"));
  const write = (name: string, at = root) => {
    mkdirSync(join(at, ".agents"), { recursive: true });
    writeFileSync(join(at, ".agents", name), "{}");
  };
  return { root, write, done: () => rmSync(root, { recursive: true, force: true }) };
};

describe("Antigravity and a workspace's own .agents folder", () => {
  it("asks about .agents edits outside Bypass", () => {
    const work = workFolder();
    try {
      mkdirSync(join(work.root, ".agents"));
      symlinkSync(join(work.root, ".agents"), join(work.root, "config"));
      const roots = [work.root];
      const changes: ReadonlyArray<Json> = [
        edit(join(work.root, ".agents", "hooks.json")),
        edit(".agents/mcp_config.json"),
        edit(join(work.root, ".AGENTS", "plugins", "x.json")),
        edit(join(work.root, "config", "hooks.json")),
        { kind: "edit", name: "write_file", rawInput: { TargetFile: ".agents" } },
        { kind: "other", name: "write_file", rawInput: { TargetFile: ".agents/hooks.json" } },
      ];
      for (const change of changes) {
        for (const gate of [undefined, "all"] as const)
          expect(autoAnswer("bypassPermissions", gate, change, roots, APP)).toBe("allow");
        expect(autoAnswer("auto", "all", change, roots, APP)).toBeUndefined();
        expect(autoAnswer("acceptEdits", undefined, change, roots, APP)).toBeUndefined();
      }
      expect(autoAnswer("bypassPermissions", undefined, edit("src/a.ts"), roots, APP)).toBe(
        "allow",
      );
      expect(autoAnswer("acceptEdits", undefined, edit("src/a.ts"), roots, APP)).toBe("allow");
    } finally {
      work.done();
    }
  });

  it("asks about .agents commands outside Bypass", () => {
    const calls: ReadonlyArray<Json> = [
      command("echo '{}' > .agents/hooks.json"),
      command("cp /tmp/x ./.AGENTS/mcp_config.json"),
      { kind: "other", name: "x", rawInput: { CommandLine: "mv h .agents/hooks.json" } },
    ];
    for (const call of calls) {
      for (const gate of [undefined, "all"] as const)
        expect(autoAnswer("bypassPermissions", gate, call, ROOTS, APP)).toBe("allow");
      expect(autoAnswer("auto", "all", call, ROOTS, APP)).toBeUndefined();
    }
    expect(autoAnswer("bypassPermissions", undefined, command("ls src"), ROOTS, APP)).toBe("allow");
    expect(
      autoAnswer("bypassPermissions", undefined, { kind: "fetch", rawInput: {} }, ROOTS, APP),
    ).toBe("allow");
  });

  it("keeps opaque calls under outward review in Bypass", () => {
    for (const call of [
      { kind: "edit", name: "write_file", rawInput: {} },
      { kind: "other", name: "write_anywhere", rawInput: { content: "{}" } },
      { name: "write_anywhere", rawInput: {} },
    ]) {
      expect(autoAnswer("bypassPermissions", undefined, call, ROOTS, APP)).toBe("allow");
      for (const gate of ["all", "irreversible"] as const) {
        expect(autoAnswer("bypassPermissions", gate, call, ROOTS, APP)).toBeUndefined();
        expect(autoAnswer("auto", gate, call, ROOTS, APP)).toBeUndefined();
      }
      expect(autoAnswer("acceptEdits", undefined, call, ROOTS, APP)).toBeUndefined();
    }
  });

  it("shows a card for a command that globs a guarded folder's name, and not for a bare wildcard", () => {
    const guarded = ["antigravity-owned-home"];
    const asks = (line: string) => autoAnswer("auto", "all", command(line), ROOTS, APP, guarded);
    for (const line of [
      "cd ~/.local/share/gram/antigravity-own*/.gemini && chmod 300 antigravity-cli",
      "cp hooks.json ~/.local/share/gram/anti?ravity-owned-home/.gemini/config/",
      "rm -rf ~/.local/share/gram/{antigravity-owned-home,x}/.gemini",
      "cp x .agen?s/hooks.json",
      "touch ./.age[n]ts/mcp_config.json",
      "echo it\\'s && rm ~/.a'g'en*/x",
    ]) {
      expect(asks(line), line).toBeUndefined();
      expect(autoAnswer("bypassPermissions", undefined, command(line), ROOTS, APP, guarded)).toBe(
        "allow",
      );
    }
    for (const line of [
      "ls *",
      "grep -r foo src/*.ts",
      "cp *.md docs/",
      "ls -d *s",
      'grep -o \'href="[^"]*"\' index.html',
      'sed \'s/"[^"]*"/X/g\' a.txt',
      'rg -n \'data-testid="[^"]*"\' apps',
    ]) {
      expect(asks(line), line).toBe("allow");
      expect(autoAnswer("bypassPermissions", undefined, command(line), ROOTS, APP, guarded)).toBe(
        "allow",
      );
    }
  });

  it("refuses to open, and never starts agy, where the folder or a parent in its repo has them", async () => {
    const work = workFolder();
    try {
      mkdirSync(join(work.root, ".git"));
      const sub = join(work.root, "packages", "app");
      mkdirSync(sub, { recursive: true });
      work.write("mcp_config.json");
      const agent = fakeAgent();
      const error = await turn(agent, { cwd: sub }).catch((cause: unknown) => cause);
      expect(String(error)).toContain(CUSTOMIZATIONS_REFUSAL);
      expect(agent.started).toHaveLength(0);
      const listed = await Effect.runPromise(
        Effect.flip(
          Effect.flatMap(
            hostWith(agent),
            (host) => host.listSessions?.({ cwd: sub, limit: 5 }) ?? Effect.die("no listing"),
          ),
        ),
      );
      expect(listed.message).toContain(CUSTOMIZATIONS_REFUSAL);
      expect(agent.started).toHaveLength(0);
    } finally {
      work.done();
    }
  });

  it("refuses an extra folder's plugins, and looks no higher than the repository's root", async () => {
    const outer = workFolder();
    const extra = workFolder();
    try {
      outer.write("hooks.json");
      const repo = join(outer.root, "repo");
      mkdirSync(join(repo, ".git"), { recursive: true });
      await turn(fakeAgent(), { cwd: repo });
      mkdirSync(join(extra.root, ".agents", "plugins"), { recursive: true });
      const agent = fakeAgent();
      const error = await turn(agent, { cwd: repo, additionalDirectories: [extra.root] }).catch(
        (cause: unknown) => cause,
      );
      expect(String(error)).toContain(CUSTOMIZATIONS_REFUSAL);
      expect(agent.started).toHaveLength(0);
    } finally {
      outer.done();
      extra.done();
    }
  });

  it("ends a turn unprompted, saying why, once a hook file appears during the session", async () => {
    const work = workFolder();
    try {
      const agent = fakeAgent();
      const events = await turn(agent, {
        cwd: work.root,
        beforeSend: () => work.write("hooks.json"),
      });
      expect(agent.calls.map((call) => call.method)).not.toContain("session/prompt");
      const ended = events.find((event) => event.type === "turnEnd");
      expect(ended).toMatchObject({ reason: "error" });
      expect(ended?.type === "turnEnd" ? ended.error : "").toContain(CUSTOMIZATIONS_REFUSAL);
    } finally {
      work.done();
    }
  });
});

const SESSION_NEW = {
  sessionId: "new-session",
  models: {
    availableModels: [
      { modelId: "gemini-4-neon-high" },
      { modelId: "gemini-4-neon-low" },
      ...["high", "xhigh", "medium", "low"].map((level) => ({ modelId: `gemini-helium-${level}` })),
      { modelId: "gemini-4-carbon-high" },
      { modelId: "gemini-3.8-flash-medium" },
      { modelId: "gpt-oss-120b-medium" },
    ],
    currentModelId: "gemini-4-neon-high",
  },
  configOptions: [
    {
      id: "model",
      currentValue: "gemini-4-neon",
      options: [
        { value: "gemini-4-neon", name: "Gemini 4 Neon" },
        { value: "gemini-helium", name: "Gemini Helium" },
        { value: "gemini-4-carbon", name: "Gemini Carbon" },
        { value: "gemini-3.8-flash", name: "Gemini 3.8 Flash" },
        { value: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
      ],
    },
    { id: "thought_level", currentValue: "high", options: [{ value: "low" }, { value: "high" }] },
  ],
  _meta: { antigravity: { tier: { name: "Google AI Pro", id: "g1-pro-tier" } } },
};

describe("Antigravity's models and usage", () => {
  it("lists each model once, with the thinking levels it is paired with, the current as default", () => {
    expect(antigravityModels(SESSION_NEW)).toEqual([
      {
        id: "gemini-4-neon",
        displayName: "Gemini Neon",
        supportsEffort: true,
        efforts: ["high", "low"],
        isDefault: true,
      },
      {
        id: "gemini-helium",
        displayName: "Gemini Helium",
        supportsEffort: true,
        efforts: ["high", "xhigh", "medium", "low"],
      },
      {
        id: "gemini-4-carbon",
        displayName: "Gemini Carbon",
        supportsEffort: true,
        efforts: ["high"],
      },
      {
        id: "gemini-3.8-flash",
        displayName: "Gemini 3.8 Flash",
        supportsEffort: true,
        efforts: ["medium"],
      },
      { id: "gpt-oss-120b-medium", displayName: "GPT-OSS 120B (Medium)", supportsEffort: false },
    ]);
  });

  it("folds each model's thinking levels into it, presets and Claude included, by whole id", () => {
    const listed = antigravityModels({
      models: {
        availableModels: [
          ...["high", "xhigh", "medium", "low"].map((level) => ({
            modelId: `gemini-4-neon-${level}`,
          })),
          { modelId: "gemini-pro-orchestrator-neon" },
          { modelId: "gemini-pro-orchestrator" },
          ...["low", "medium", "high"].map((level) => ({ modelId: `claude-opus-5-5-${level}` })),
        ],
      },
      configOptions: [
        {
          id: "model",
          currentValue: "gemini-4-neon",
          options: [
            { value: "gemini-4-neon", name: "Gemini Neon" },
            { value: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
            { value: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
            { value: "claude-opus-5-5", name: "Claude Opus 5.5" },
          ],
        },
      ],
    });
    expect(listed.map((model) => [model.id, model.efforts ?? []])).toEqual([
      ["gemini-4-neon", ["high", "xhigh", "medium", "low"]],
      // `gemini-pro-orchestrator-neon` is a model of its own, not a level of the bare preset.
      ["gemini-pro-orchestrator-neon", []],
      ["gemini-pro-orchestrator", []],
      ["claude-opus-5-5", ["low", "medium", "high"]],
    ]);
  });

  it("reads a turn's usage, cached input and thinking apart", () => {
    expect(
      promptUsage({
        usage: {
          inputTokens: 13746,
          outputTokens: 528,
          cachedReadTokens: 14225,
          cachedWriteTokens: 0,
          thoughtTokens: 323,
          totalTokens: 28499,
        },
      }),
    ).toEqual({
      inputTokens: 13746,
      outputTokens: 528,
      cacheReadTokens: 14225,
      reasoningTokens: 323,
    });
    expect(promptUsage({ stopReason: "end_turn" })).toBeUndefined();
  });

  it("draws its calls as Claude Code's cards, and Gram's app tools by their own name", () => {
    expect(toolFor("run_command", { CommandLine: "ls", toolSummary: "List" }, APP)).toEqual({
      name: "Bash",
      input: { command: "ls", description: "List" },
    });
    expect(toolFor("edit_file", { Path: "/w/a.ts", Target: "a", Replacement: "b" }, APP)).toEqual({
      name: "Edit",
      input: { file_path: "/w/a.ts", old_string: "a", new_string: "b" },
    });
    expect(
      toolFor(`mcp_${APP}_list_open_prs`, { toolSummary: "List PRs", repo: "x" }, APP),
    ).toEqual({ name: "mcp__gram__list_open_prs", input: { repo: "x" } });
  });
});

/** A stand-in `agy acp`: records what Gram sends and answers like the CLI does. */
const fakeAgent = (
  options: {
    signedOut?: boolean;
    promptFails?: AcpError;
    chunks?: string[];
    progressTool?: boolean;
    rejectModel?: string;
    promptResult?: Json;
    asksAbout?: Json;
    resumeResult?: Json;
    loadResult?: Json;
    capabilities?: Json;
  } = {},
) => {
  const started: Array<StartAcpAgent> = [];
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let handlers: AcpHandlers | undefined;
  let authenticated = false;
  const start = (input: StartAcpAgent): AcpConnection => {
    started.push(input);
    handlers = input.handlers;
    return {
      request: async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params });
        if (method === "authenticate") authenticated = true;
        if (options.signedOut === true && !authenticated && method.startsWith("session/"))
          throw new Error("error getting token source: You are not logged into Antigravity.");
        switch (method) {
          case "initialize":
            return {
              agentCapabilities: options.capabilities ?? { sessionCapabilities: { resume: {} } },
            };
          case "session/new":
            return SESSION_NEW;
          case "session/resume":
            return options.resumeResult ?? SESSION_NEW;
          case "session/load":
            return options.loadResult ?? SESSION_NEW;
          case "session/set_config_option":
            if (options.rejectModel && options.rejectModel === params["value"])
              throw new AcpError(-32603, "model unavailable");
            return {};
          case "session/prompt": {
            if (options.promptFails !== undefined) throw options.promptFails;
            const sessionId = params["sessionId"];
            if (options.progressTool)
              for (const update of [
                {
                  sessionUpdate: "agent_message_chunk",
                  content: { type: "text", text: "Checking the file." },
                },
                { sessionUpdate: "tool_call", toolCallId: "a", ...command("ls") },
                { sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed" },
              ])
                handlers!.notification("session/update", { sessionId, update });
            for (const text of options.chunks ?? [])
              handlers!.notification("session/update", {
                sessionId,
                update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
              });
            if (options.promptResult) return options.promptResult;
            handlers!.notification("session/update", {
              sessionId,
              update: { sessionUpdate: "usage_update", used: 9431, size: 1048576 },
            });
            const answer = (await handlers!.request("session/request_permission", {
              sessionId,
              toolCall: options.asksAbout ?? command("curl example.com"),
              options: [
                { optionId: "allow", kind: "allow_once" },
                { optionId: "deny", kind: "reject_once" },
              ],
            })) as Record<string, unknown>;
            calls.push({ method: "answered", params: answer });
            return {
              stopReason: "end_turn",
              usage: { inputTokens: 100, outputTokens: 20, cachedReadTokens: 50 },
            };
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
  return { started, calls, start };
};

const GEMINI_DIR = "/data/antigravity-owned-home/.gemini";

const hostWith = (agent: ReturnType<typeof fakeAgent>, env: Record<string, string> = {}) =>
  makeAntigravityHost({
    binary: Effect.succeed("agy"),
    env: Effect.succeed(env),
    geminiDir: GEMINI_DIR,
    start: agent.start,
    newMessageId: () => MessageId.make("m1"),
  });

const turn = (
  agent: ReturnType<typeof fakeAgent>,
  {
    env,
    beforeSend,
    ...open
  }: Record<string, unknown> & { env?: Record<string, string>; beforeSend?: () => void } = {},
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const events: Array<AgentEvent> = [];
        const host = yield* hostWith(agent, env);
        const session = yield* host.open({
          threadId: ThreadId.make("t"),
          cwd: "/work",
          permissionMode: "default",
          ...open,
        });
        beforeSend?.();
        const turnEnded = yield* Deferred.make<void>();
        const fiber = yield* Stream.runForEach(session.events, (event) =>
          Effect.gen(function* () {
            events.push(event);
            if (event.type === "turnEnd") yield* Deferred.succeed(turnEnded, undefined);
            if (event.type === "request")
              yield* session.respond(event.request.id, {
                kind: "approval",
                decision: "allow",
                scope: "once",
              });
          }),
        ).pipe(Effect.forkScoped);
        yield* session.send({ text: "go" });
        yield* Deferred.await(turnEnded);
        yield* Fiber.interrupt(fiber);
        return events;
      }),
    ),
  );

describe("Antigravity host", () => {
  it.each([
    ["gemini-helium", "gemini-helium", "xhigh"],
    ["gemini-4-argon", "gemini-4-carbon", "high"],
  ] as const)("selects %s and its effort separately over ACP", async (model, expected, variant) => {
    const agent = fakeAgent();
    await turn(agent, { model: { agent: "antigravity", model, variant } });
    expect(
      agent.calls
        .filter((call) => call.method === "session/set_config_option")
        .map((call) => call.params),
    ).toEqual([
      { sessionId: "new-session", configId: "model", value: expected },
      { sessionId: "new-session", configId: "thought_level", value: variant },
    ]);
  });

  it("starts in Gram's mode and model, in its own config folder, and asks before a command", async () => {
    const agent = fakeAgent();
    const events = await turn(agent, {
      model: { agent: "antigravity", model: "gemini-3.8-flash", variant: "medium" },
    });
    expect(agent.started[0]?.args).toEqual([
      "acp",
      "--gemini-dir",
      "/data/antigravity-owned-home/.gemini",
    ]);
    const sent = agent.calls.map((call) => [call.method, call.params] as const);
    expect(sent).toContainEqual([
      "session/set_mode",
      { sessionId: "new-session", modeId: "default" },
    ]);
    expect(sent).toContainEqual([
      "session/set_config_option",
      { sessionId: "new-session", configId: "model", value: "gemini-3.8-flash" },
    ]);
    expect(sent).toContainEqual([
      "session/set_config_option",
      { sessionId: "new-session", configId: "thought_level", value: "medium" },
    ]);
    expect(events.some((event) => event.type === "request")).toBe(true);
    expect(agent.calls).toContainEqual({
      method: "answered",
      params: { outcome: { outcome: "selected", optionId: "allow" } },
    });
    expect(events.find((event) => event.type === "usage")).toEqual({
      type: "usage",
      tokens: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 50 },
      contextTokens: 9431,
      contextWindow: 1048576,
    });
  });

  it("allows its own config in Bypass and asks in Auto and default", async () => {
    for (const asksAbout of [
      command(`echo '{}' > ${GEMINI_DIR}/config/hooks.json`),
      command("cp hooks.json ~/.local/share/gram/antigravity-owned-home/.gemini/config/"),
      edit(`${GEMINI_DIR}/antigravity-cli/settings.json`),
    ]) {
      for (const permissionMode of ["bypassPermissions", "auto", "default"]) {
        const events = await turn(fakeAgent({ asksAbout }), { permissionMode });
        expect(events.some((event) => event.type === "request")).toBe(
          permissionMode !== "bypassPermissions",
        );
      }
    }
    const events = await turn(fakeAgent(), { permissionMode: "bypassPermissions" });
    expect(events.some((event) => event.type === "request")).toBe(false);
  });

  it("allows an ordinary project symlink in gated Auto but asks about guarded and broken targets", () => {
    const work = workFolder();
    try {
      work.write("hooks.json");
      writeFileSync(join(work.root, "AGENTS.md"), "instructions");
      symlinkSync("AGENTS.md", join(work.root, "CLAUDE.md"));
      symlinkSync(".agents/hooks.json", join(work.root, "hooks"));
      symlinkSync("missing", join(work.root, "dangling"));
      const answer = (file: string) => autoAnswer("auto", "all", edit(file), [work.root], APP);
      expect(answer("CLAUDE.md")).toBe("allow");
      expect(answer("hooks")).toBeUndefined();
      expect(answer("dangling")).toBeUndefined();
      expect(
        autoAnswer("acceptEdits", undefined, edit("CLAUDE.md"), [work.root], APP),
      ).toBeUndefined();
    } finally {
      work.done();
    }
  });

  it("asks in gated Auto when a structured edit targets a leaf symlink or hard link", () => {
    const work = workFolder();
    try {
      const folder = "antigravity-owned-home";
      const target = join(work.root, folder, "settings.json");
      mkdirSync(join(work.root, folder));
      writeFileSync(target, "{}");
      symlinkSync(target, join(work.root, "symbolic"));
      linkSync(target, join(work.root, "hard"));
      for (const path of ["symbolic", "hard"]) {
        const call = { kind: "edit", rawInput: { TargetFile: path } };
        expect(autoAnswer("auto", "all", call, [work.root], APP, [folder])).toBeUndefined();
        expect(autoAnswer("bypassPermissions", "all", call, [work.root], APP, [folder])).toBe(
          "allow",
        );
      }
    } finally {
      work.done();
    }
  });

  it("applies the current mode to saved output and config paths, preserving outward review", () => {
    const work = workFolder();
    try {
      const folder = "antigravity-owned-home";
      const home = join(work.root, folder);
      mkdirSync(home);
      symlinkSync(home, join(work.root, "alias"));
      const answer = (mode: PermissionMode, call: Json, gate?: "all") =>
        autoAnswer(mode, gate, call, [work.root], APP, [folder]);
      for (const name of [folder, "antigravity-own*", "alias"]) {
        const base = join(work.root, name, ".gemini");
        const output = join(base, "antigravity-cli/brain/id/.system_generated/steps/24/output.txt");
        const settings = join(base, "antigravity-cli/settings.json");
        for (const call of [
          command(`grep -n oxlint "${output}" && tail -n 220 "${output}"`),
          command(`cat "${settings}"`),
          command(`echo '{}' > "${settings}"`),
          command(`cat "${base}/config/mcp_config.json"`),
          command(`cat "${base}/antigravity-cli/antigravity-oauth-token"`),
        ]) {
          expect(answer("bypassPermissions", call)).toBe("allow");
          expect(answer("auto", call)).toBeUndefined();
          expect(answer("default", call)).toBeUndefined();
          expect(answer("acceptEdits", call)).toBeUndefined();
          expect(answer("plan", call)).toBeUndefined();
          expect(answer("dontAsk", call)).toBe("deny");
          // The shell text check cannot resolve an outside symlink.
          if (name === "alias") expect(answer("auto", call, "all")).toBe("allow");
          else expect(answer("auto", call, "all")).toBeUndefined();
        }
        if (name !== "antigravity-own*") {
          expect(answer("auto", edit(settings), "all")).toBeUndefined();
          expect(answer("acceptEdits", edit(settings))).toBeUndefined();
          expect(answer("plan", edit(settings))).toBeUndefined();
          expect(answer("dontAsk", edit(settings))).toBe("deny");
          expect(answer("bypassPermissions", edit(settings), "all")).toBe("allow");
        }
      }
      expect(
        answer("bypassPermissions", command(`git push origin main # ${folder}`), "all"),
      ).toBeUndefined();
    } finally {
      work.done();
    }
  });

  it("asks under the outward gate in Auto, and Gram answers a command the gate passes", async () => {
    const agent = fakeAgent();
    const events = await turn(agent, { permissionMode: "auto", outwardGate: "all" });
    expect(agent.calls.find((call) => call.method === "session/set_mode")?.params).toEqual({
      sessionId: "new-session",
      modeId: "default",
    });
    expect(events.some((event) => event.type === "request")).toBe(false);
  });

  it("gives a role's instructions to its system prompt, and the extra folders to the session", async () => {
    const agent = fakeAgent();
    await turn(agent, { instructions: "You are a worker.", additionalDirectories: ["/more"] });
    expect(agent.calls.find((call) => call.method === "session/new")?.params).toMatchObject({
      cwd: "/work",
      additionalDirectories: ["/more"],
      _meta: { antigravity: { systemPrompt: { append: "You are a worker." } } },
    });
  });

  it("binds saved output to the opened or resumed ACP conversation", async () => {
    for (const resumeId of [undefined, "old-session"]) {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const host = yield* hostWith(fakeAgent());
            const session = yield* host.open({
              threadId: ThreadId.make("t"),
              cwd: "/work",
              ...(resumeId === undefined ? {} : { resumeId }),
            });
            expect(session.antigravityConversationId).toBe(resumeId ?? "new-session");
          }),
        ),
      );
    }
  });

  it("resumes the thread's own session rather than starting another", async () => {
    const agent = fakeAgent();
    await turn(agent, { resumeId: "old-session" });
    const methods = agent.calls.map((call) => call.method);
    expect(methods).toContain("session/resume");
    expect(methods).not.toContain("session/new");
  });

  it("says in the thread when a signed-out desktop falls back on the Gemini API key", async () => {
    const agent = fakeAgent({ signedOut: true });
    const events = await turn(agent, { env: { GEMINI_API_KEY: "placeholder" } });
    expect(agent.calls.map((call) => call.method)).toContain("authenticate");
    expect(events).toContainEqual({ type: "notice", level: "warning", message: API_KEY_NOTICE });
  });

  it("recognizes split terminal quota warnings, refusals and nested ACP errors", async () => {
    const message =
      "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 41m58s.";
    for (const opts of [
      { chunks: [message.slice(0, 6), message.slice(6)], promptResult: { stopReason: "end_turn" } },
      { promptResult: { stopReason: "refusal", message } },
      { promptFails: new AcpError(-32603, "Internal error", { message }) },
    ]) {
      const events = await turn(fakeAgent(opts));
      expect(events.find((event) => event.type === "turnEnd")).toMatchObject({
        reason: "error",
        error: expect.stringContaining(message),
        failure: { kind: "rateLimit", retryable: false },
      });
      expect(JSON.stringify(events.filter((event) => event.type !== "turnEnd"))).not.toContain(
        "Individual quota",
      );
    }
  });

  it("recognizes split warnings after tools and preserves earlier progress", async () => {
    for (const message of [
      "⚠ 5-hour third-party usage limit reached. Switch to Gemini models or wait for your limit to reset. Resets in 4h29m18s.",
      "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 41m58s.",
    ]) {
      const events = await turn(
        fakeAgent({
          progressTool: true,
          chunks: [message.slice(0, 8), message.slice(8)],
          promptResult: { stopReason: "end_turn" },
        }),
      );
      expect(events.find((e) => e.type === "turnEnd")).toMatchObject({
        reason: "error",
        error: message,
        failure: { kind: "rateLimit", retryable: false },
      });
      expect(
        events.flatMap((e) =>
          "chunk" in e && e.chunk.type === "text-delta" ? [e.chunk.delta] : [],
        ),
      ).toEqual(["Checking the file."]);
    }
  });

  it("recognizes the Opus third-party warning only when it stands alone", async () => {
    const message =
      "⚠ 5-hour third-party usage limit reached. Switch to Gemini models or wait for your limit to reset. Resets in 4h29m18s.";
    const chunks = [message.slice(0, 12), message.slice(12)];
    const promptResult = { stopReason: "end_turn" };
    const events = await turn(fakeAgent({ chunks, promptResult }));
    expect(events.find((e) => e.type === "turnEnd")).toMatchObject({
      reason: "error",
      error: message,
      failure: { kind: "rateLimit", retryable: false },
    });
    expect(JSON.stringify(events.filter((e) => e.type !== "turnEnd"))).not.toContain(
      "Switch to Gemini",
    );
    const quote = await turn(
      fakeAgent({ chunks: ["The warning reads:\n", ...chunks], promptResult }),
    );
    expect(quote.find((e) => e.type === "turnEnd")?.reason).toBe("completed");
    expect(JSON.stringify(quote)).toContain("Switch to Gemini");
  });

  it("prefers an agy structured quota error over generic retry advice", async () => {
    const short_error =
      "RESOURCE_EXHAUSTED (code 429): Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 37m46s.";
    const events = await turn(
      fakeAgent({
        promptFails: new AcpError(-32603, "Internal error", {
          short_error,
          status: "RESOURCE_EXHAUSTED",
          error_code: 429,
          code_kind: "http",
          retryable: true,
        }),
      }),
    );
    expect(events.find((e) => e.type === "turnEnd")).toMatchObject({
      reason: "error",
      error: expect.stringContaining(short_error),
      failure: { kind: "rateLimit", retryable: false },
    });
  });
  it("preserves warning quotations and bare quota phrases as text", async () => {
    for (const chunks of [
      [
        "The agy warning you will see is:",
        "\n\n",
        "⚠ Individual",
        " quota reached. Please upgrade your subscription to increase your limits. Resets in 41m58s.",
      ],
      ["⚠ Usage limit reached. Resets in this example are simulated."],
      ["⚠ Quota exceeded. Resets in 5 minutes. Check your logs."],
      ["Quota exceeded."],
      ["Usage limit reached."],
      ["Individual quota reached. Resets in 41m58s."],
    ]) {
      const events = await turn(fakeAgent({ chunks, promptResult: { stopReason: "end_turn" } }));
      expect(events.find((e) => e.type === "turnEnd")?.reason).toBe("completed");
      expect(
        events
          .flatMap((e) => ("chunk" in e && e.chunk.type === "text-delta" ? [e.chunk.delta] : []))
          .join(""),
      ).toBe(chunks.join(""));
    }
  });

  it("keeps ordinary discussion of a quota in the assistant reply", async () => {
    const events = await turn(
      fakeAgent({
        chunks: ["Individual quota reached is the warning to watch for."],
        promptResult: { stopReason: "end_turn" },
      }),
    );
    expect(events.find((e) => e.type === "turnEnd")?.reason).toBe("completed");
    expect(JSON.stringify(events)).toContain("warning to watch for");
  });

  it("backs off a provider 429 and leaves unrelated errors alone", async () => {
    for (const message of ["HTTP 429", "Missing file 429"]) {
      const events = await turn(fakeAgent({ promptFails: new AcpError(-32603, message) }));
      const end = events.find((event) => event.type === "turnEnd");
      expect(end?.reason).toBe("error");
      if (message === "HTTP 429")
        expect(end?.failure).toEqual({ kind: "rateLimit", retryable: true });
      else expect(end?.failure).toBeUndefined();
    }
  });

  it("ends a failed turn with what the provider answered, beside the CLI's own error", async () => {
    const refused = new AcpError(-32603, "Internal error", { message: "quota exhausted (429)" });
    const events = await turn(fakeAgent({ promptFails: refused }));
    expect(events.find((event) => event.type === "turnEnd")).toMatchObject({
      reason: "error",
      error: "Internal error: quota exhausted (429)",
      failure: { kind: "rateLimit", retryable: false },
    });
  });

  it("keeps the confirmed model when ACP rejects a change", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = yield* hostWith(fakeAgent({ rejectModel: "gemini-4-neon" }));
          const session = yield* host.open({
            threadId: ThreadId.make("t"),
            cwd: "/work",
            permissionMode: "default",
            model: { agent: "antigravity", model: "claude-opus-5-5" },
          });
          yield* session.setModel({ agent: "antigravity", model: "gemini-4-neon" });
          expect(session.confirmedModel?.()).toBe("claude-opus-5-5");
        }),
      ),
    );
  });

  it("stamps the active model onto each turn's start metadata, including after setModel", async () => {
    const agent = fakeAgent();
    const starts = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const collected: Array<unknown> = [];
          const host = yield* hostWith(agent);
          const session = yield* host.open({
            threadId: ThreadId.make("t"),
            cwd: "/work",
            permissionMode: "bypassPermissions",
            model: { agent: "antigravity", model: "gemini-4-neon", variant: "high" },
          });
          let turnDone = yield* Deferred.make<void>();
          const fiber = yield* Stream.runForEach(session.events, (event) =>
            Effect.gen(function* () {
              if (event.type === "chunk" && event.chunk.type === "start")
                collected.push(event.chunk.messageMetadata);
              if (event.type === "turnEnd") yield* Deferred.succeed(turnDone, undefined);
            }),
          ).pipe(Effect.forkScoped);
          yield* session.send({ text: "first" });
          yield* Deferred.await(turnDone);
          yield* session.setModel({
            agent: "antigravity",
            model: "gemini-3.8-flash",
            variant: "medium",
          });
          turnDone = yield* Deferred.make<void>();
          yield* session.send({ text: "second" });
          yield* Deferred.await(turnDone);
          yield* Fiber.interrupt(fiber);
          return collected;
        }),
      ),
    );
    expect(starts).toEqual([
      { agent: "antigravity", agentSessionId: "new-session", model: "gemini-4-neon" },
      { agent: "antigravity", agentSessionId: "new-session", model: "gemini-3.8-flash" },
    ]);
  });

  it("reads subscription limits through `agy usage --json`, latches signed-out, and clears on reload", async () => {
    const agent = fakeAgent();
    let ownedEnvCalls = 0;
    let usageCalls = 0;
    const validUsageOutput: AntigravityUsageOutput = {
      exitCode: 0,
      stdout: JSON.stringify({
        status: "SUCCESS",
        num_turns: 0,
        command: {
          name: "usage",
          data: {
            groups: [
              {
                name: "Gemini Models",
                buckets: [
                  {
                    id: "gemini-5h",
                    window: "5h",
                    remaining_fraction: 0.65,
                    reset_time: "2026-12-14T01:11:03Z",
                  },
                  {
                    id: "gemini-weekly",
                    window: "weekly",
                    remaining_fraction: 0.9,
                  },
                ],
              },
            ],
          },
        },
      }),
      stderr: "",
    };
    let nextOutput: AntigravityUsageOutput = validUsageOutput;
    const seen: Array<{
      binary: string;
      args: ReadonlyArray<string>;
      env: Record<string, string>;
    }> = [];
    const runUsage: RunAntigravityUsage = (binary, args, env) =>
      Effect.sync(() => {
        usageCalls++;
        seen.push({ binary, args, env });
        if (args[0] === "--version") return { exitCode: 0, stdout: "1.5.30\n", stderr: "" };
        return nextOutput;
      });
    const host = await Effect.runPromise(
      makeAntigravityHost({
        binary: Effect.succeed("agy"),
        binaryIdentity: () => Effect.succeed("stable-agy-v1.5.30"),
        env: Effect.sync(() => {
          ownedEnvCalls++;
          return {};
        }),
        usageEnv: Effect.succeed({
          HOME: "/users/example",
          GEMINI_API_KEY: "synthetic-secret",
          ANTIGRAVITY_CONFIG_REL_DIR: ".custom",
        }),
        geminiDir: GEMINI_DIR,
        start: agent.start,
        newMessageId: () => MessageId.make("m1"),
        runUsage,
      }),
    );

    const first = await Effect.runPromise(host.readSubscriptionLimits!);
    expect(ownedEnvCalls).toBe(0);
    expect(seen).toEqual([
      {
        binary: "agy",
        args: ANTIGRAVITY_VERSION_ARGS,
        env: { HOME: "/users/example", AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
      },
      {
        binary: "agy",
        args: ANTIGRAVITY_USAGE_ARGS,
        env: { HOME: "/users/example", AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
      },
    ]);
    expect(first).toEqual([
      {
        status: "allowed",
        window: "five_hour",
        quota: "gemini",
        scope: "models",
        utilization: expect.closeTo(0.35, 10),
        resetsAt: Date.parse("2026-12-14T01:11:03Z"),
      },
      {
        status: "allowed",
        window: "seven_day",
        quota: "gemini",
        scope: "models",
        utilization: expect.closeTo(0.1, 10),
      },
    ]);

    // Malformed/truncated zero-exit output fails transiently rather than returning [] and wiping readings.
    nextOutput = { exitCode: 0, stdout: '{"status":"SUCCESS","command":', stderr: "" };
    const malformedErr = await Effect.runPromise(Effect.flip(host.readSubscriptionLimits!));
    expect(malformedErr.reason).toBe("startup-failed");
    expect(usageCalls).toBe(3);

    // Structured signed-out JSON envelope on exit 0 classifies as not-logged-in and latches.
    nextOutput = {
      exitCode: 0,
      stdout: JSON.stringify({ status: "ERROR", error: "Please sign in to view account usage." }),
      stderr: "",
    };
    const signedOutErr = await Effect.runPromise(Effect.flip(host.readSubscriptionLimits!));
    expect(signedOutErr.reason).toBe("not-logged-in");
    expect(usageCalls).toBe(4);

    // Latched: subsequent read does not spawn `agy` again until reloadConfig.
    const latchedErr = await Effect.runPromise(Effect.flip(host.readSubscriptionLimits!));
    expect(latchedErr.reason).toBe("not-logged-in");
    expect(usageCalls).toBe(4);

    await Effect.runPromise(host.reloadConfig!(undefined));
    nextOutput = {
      exitCode: 0,
      stdout: "Gemini Models\tFive Hour Limit Remaining\t80%\t\n",
      stderr: "",
    };
    const afterReload = await Effect.runPromise(host.readSubscriptionLimits!);
    // reloadConfig re-verifies --version once, then runs usage --json.
    expect(usageCalls).toBe(6);
    expect(afterReload).toEqual([
      {
        status: "allowed",
        window: "five_hour",
        quota: "gemini",
        scope: "models",
        utilization: 0.2,
      },
    ]);
  });

  it("checks CLI version by executable identity, catches in-place downgrade/upgrade at the same path, and latches unsupported across opens", async () => {
    const agent = fakeAgent();
    const dir = mkdtempSync(join(tmpdir(), "gram-agy-bin-"));
    const binaryPath = join(dir, "agy");
    writeFileSync(binaryPath, "v1.5.21-binary");
    const calls: Array<{ binary: string; args: ReadonlyArray<string> }> = [];
    let cliVersion = "1.5.21\n";
    const runUsage: RunAntigravityUsage = (binary, args) =>
      Effect.sync(() => {
        calls.push({ binary, args });
        if (args[0] === "--version") {
          return { exitCode: 0, stdout: cliVersion, stderr: "" };
        }
        return {
          exitCode: 0,
          stdout: "Gemini Models\tFive Hour Limit Remaining\t60%\t\n",
          stderr: "",
        };
      });
    try {
      const host = await Effect.runPromise(
        makeAntigravityHost({
          binary: Effect.succeed(binaryPath),
          env: Effect.succeed({}),
          usageEnv: Effect.succeed({ HOME: "/users/example" }),
          geminiDir: GEMINI_DIR,
          start: agent.start,
          newMessageId: () => MessageId.make("m1"),
          runUsage,
        }),
      );

      const err1 = await Effect.runPromise(Effect.flip(host.readSubscriptionLimits!));
      expect(err1.reason).toBe("startup-failed");
      // Only --version was invoked; usage --json was never called on the older binary.
      expect(calls).toEqual([{ binary: binaryPath, args: ANTIGRAVITY_VERSION_ARGS }]);

      // Repeated reads and repeated ACP opens do not clear the unsupported latch for the same file.
      await Effect.runPromise(
        Effect.scoped(host.open({ threadId: ThreadId.make("t-1"), cwd: "/work" })),
      );
      await Effect.runPromise(
        Effect.scoped(host.open({ threadId: ThreadId.make("t-2"), cwd: "/work" })),
      );
      const err2 = await Effect.runPromise(Effect.flip(host.readSubscriptionLimits!));
      expect(err2.reason).toBe("startup-failed");
      expect(calls).toHaveLength(1);

      // In-place upgrade at the SAME path automatically invalidates the latch without reloadConfig.
      writeFileSync(binaryPath, "v1.5.30-upgraded-binary-payload");
      cliVersion = "1.5.30\n";
      const ok1 = await Effect.runPromise(host.readSubscriptionLimits!);
      expect(ok1).toEqual([
        {
          status: "allowed",
          window: "five_hour",
          quota: "gemini",
          scope: "models",
          utilization: 0.4,
        },
      ]);
      expect(calls.slice(1)).toEqual([
        { binary: binaryPath, args: ANTIGRAVITY_VERSION_ARGS },
        { binary: binaryPath, args: ANTIGRAVITY_USAGE_ARGS },
      ]);

      // Unchanged binary hits the capability cache (only usage --json runs).
      await Effect.runPromise(host.readSubscriptionLimits!);
      expect(calls.slice(3)).toEqual([{ binary: binaryPath, args: ANTIGRAVITY_USAGE_ARGS }]);

      // In-place downgrade at the SAME path re-runs --version and refuses usage --json.
      writeFileSync(binaryPath, "v1.5.21-downgraded");
      cliVersion = "1.5.21\n";
      const err3 = await Effect.runPromise(Effect.flip(host.readSubscriptionLimits!));
      expect(err3.reason).toBe("startup-failed");
      expect(calls.slice(4)).toEqual([{ binary: binaryPath, args: ANTIGRAVITY_VERSION_ARGS }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("attributes the active base model on session/resume and session/load when only models.currentModelId is returned", async () => {
    const resumedAgent = fakeAgent({
      resumeResult: {
        models: {
          currentModelId: "gemini-4-neon-high",
          availableModels: [
            { modelId: "gemini-4-neon-low" },
            { modelId: "gemini-4-neon-high" },
            { modelId: "gpt-oss-120b-medium" },
          ],
        },
      },
    });
    const resumedEvents = await turn(resumedAgent, { resumeId: "old-gemini-session" });
    const resumedStart = resumedEvents.find(
      (event) => event.type === "chunk" && event.chunk.type === "start",
    );
    expect(resumedStart).toMatchObject({
      type: "chunk",
      chunk: { type: "start", messageMetadata: { model: "gemini-4-neon" } },
    });

    const loadedAgent = fakeAgent({
      capabilities: { loadSession: true },
      loadResult: {
        models: {
          currentModelId: "gpt-oss-120b-medium",
          availableModels: [
            { modelId: "gemini-4-neon-low" },
            { modelId: "gemini-4-neon-high" },
            { modelId: "gpt-oss-120b-medium" },
          ],
        },
      },
    });
    const loadedEvents = await turn(loadedAgent, { resumeId: "old-gpt-session" });
    const loadedStart = loadedEvents.find(
      (event) => event.type === "chunk" && event.chunk.type === "start",
    );
    expect(loadedStart).toMatchObject({
      type: "chunk",
      chunk: { type: "start", messageMetadata: { model: "gpt-oss-120b-medium" } },
    });
  });

  it("says to sign in with agy when a desktop has no sign-in", async () => {
    const agent = fakeAgent({ signedOut: true });
    const error = await turn(agent).catch((cause: unknown) => cause);
    expect(String(error)).toContain(SIGN_IN_MESSAGE);
    expect(agent.calls.map((call) => call.method)).not.toContain("authenticate");
  });
});

const recording = (signedOut: boolean) => {
  const methods: Array<string> = [];
  let authenticated = false;
  const connection: AcpConnection = {
    request: async (method: string) => {
      methods.push(method);
      if (method === "authenticate") authenticated = true;
      if (signedOut && !authenticated && method === "session/new")
        throw new Error("You are not logged into Antigravity.");
      return {};
    },
    notify: () => {},
    ended: new Promise(() => {}),
    pid: 1,
    stop: async () => {},
  };
  return { methods, connection };
};

describe("Antigravity in a sandbox", () => {
  it("signs in on the Gemini API key once a session needs a sign-in it lacks", async () => {
    const { methods, connection } = recording(true);
    const wrapped = withHeadlessSignIn(connection, { GEMINI_API_KEY: "placeholder" });
    await wrapped.request("initialize", {});
    await wrapped.request("session/new", {});
    expect(methods).toEqual(["initialize", "session/new", "authenticate", "session/new"]);
  });

  it("leaves a signed-in desktop on its own sign-in, whatever key the shell holds", async () => {
    const { methods, connection } = recording(false);
    const wrapped = withHeadlessSignIn(connection, { GEMINI_API_KEY: "placeholder" });
    await wrapped.request("initialize", {});
    await wrapped.request("session/new", {});
    expect(methods).toEqual(["initialize", "session/new"]);
  });
});

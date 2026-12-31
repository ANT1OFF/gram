import { describe, expect, it } from "@effect/vitest";
import {
  AgentUnavailable,
  type AgentEvent,
  type GatewayProfile,
  type MessageId,
  type ProfileId,
  type ThreadId,
  XAI_BASE_URL,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import type { OpenCodeClient } from "./client.ts";
import type { OpenCodeEvent, OpenCodeModel } from "./protocol.ts";
import { SERVER_SECRETS, type OpenCodeServer, type StartOpenCodeServer } from "./server.ts";
import {
  agentModels,
  gateAllows,
  gatewayConfig,
  GATEWAY_KEY_ENV,
  isAnthropic,
  makeOpenCodeHost,
  modelRefFor,
  rulesFor,
  sessionRules,
} from "./session.ts";

const THREAD = "thr_1" as ThreadId;

/** A server stood in for `opencode serve`: it records calls and plays the events it is handed. */
const standIn = () => {
  const calls: Array<readonly [string, ...Array<unknown>]> = [];
  const started: Array<StartOpenCodeServer> = [];
  let emit: ((event: OpenCodeEvent) => void) | undefined;
  const stopped: Array<number> = [];
  const failPermissions = { on: false };
  /** OpenCode's own config has `docs`; inline config over it can turn it off. */
  const stubborn = { on: false };
  const theirs = (inline: string | undefined) => {
    const over = JSON.parse(inline ?? "{}") as { mcp?: { docs?: { enabled?: boolean } } };
    return over.mcp?.docs?.enabled === false && !stubborn.on
      ? []
      : [{ name: "docs", url: "https://docs.example.test/mcp" }];
  };
  const client: OpenCodeClient = {
    createSession: async (input) => {
      calls.push(["createSession", input]);
      return { id: "ses_1" };
    },
    getSession: async (id) => {
      calls.push(["getSession", id]);
      if (id === "ses_child") return { id, parentID: "ses_1" };
      if (id === "ses_stranger") return { id, parentID: "ses_other" };
      return id === "ses_old" ? { id } : undefined;
    },
    listSessions: async () => [{ id: "ses_1", title: "Fix it", updated: 7, directory: "/w" }],
    children: async (id) => (id === "ses_1" ? [{ id: "ses_kid" }] : []),
    configuredServers: async () => [],
    prompt: async (...args) => void calls.push(["prompt", ...args]),
    interrupt: async (...args) => void calls.push(["interrupt", ...args]),
    setPermissions: async (...args) => {
      calls.push(["setPermissions", ...args]);
      if (failPermissions.on) throw new Error("PATCH refused");
    },
    setAgent: async (...args) => void calls.push(["setAgent", ...args]),
    setModel: async (...args) => void calls.push(["setModel", ...args]),
    permissions: async () => [],
    reply: async (...args) => void calls.push(["reply", ...args]),
    models: async () => [],
    subscribe: (onEvent, signal) =>
      new Promise((resolve) => {
        emit = onEvent;
        onEvent({ type: "server.connected", data: {} });
        signal.addEventListener("abort", () => resolve());
      }),
  };
  const start = async (input: StartOpenCodeServer): Promise<OpenCodeServer> => {
    started.push(input);
    const n = started.length;
    return {
      url: "http://127.0.0.1:1",
      client: {
        ...client,
        configuredServers: async () => theirs(input.env["OPENCODE_CONFIG_CONTENT"]),
      },
      pid: 100 + n,
      alive: () => !stopped.includes(n),
      stop: async () => void stopped.push(n),
    };
  };
  return {
    calls,
    started,
    stopped,
    start,
    failPermissions,
    stubborn,
    emit: (event: OpenCodeEvent) => emit?.(event),
  };
};

const PROFILE: GatewayProfile = {
  id: "openrouter" as ProfileId,
  name: "OpenRouter",
  baseURL: "https://openrouter.ai/api/v1",
  kind: "openrouter",
  keyRef: "profile:openrouter",
  models: [
    { id: "openai/gpt-5", name: "GPT-5", contextWindow: 400_000 },
    { id: "anthropic/claude-sonnet-4.5", name: "Claude Sonnet 4.5" },
    { id: "~anthropic/claude-latest", name: "Claude latest" },
    { id: "moonshotai/kimi-k2", name: "Kimi K2" },
  ],
};

const hostWith = (stand: ReturnType<typeof standIn>) => {
  let n = 0;
  return makeOpenCodeHost({
    binary: Effect.succeed("/bin/opencode"),
    env: Effect.succeed({ PATH: "/bin" }),
    credentials: () => Effect.succeed({ profile: PROFILE, key: Redacted.make("sk-or-test") }),
    start: stand.start,
    newMessageId: () => `m${++n}` as MessageId,
  });
};

describe("the OpenCode host", () => {
  it.live("opens a session in build with the mode's rules, sends, and answers an approval", () =>
    Effect.gen(function* () {
      const stand = standIn();
      const host = yield* hostWith(stand);
      const session = yield* host.open({ threadId: THREAD, cwd: "/w" });
      const seen: Array<AgentEvent> = [];
      const reading = yield* session.events.pipe(
        Stream.runForEach((event) => Effect.sync(() => seen.push(event))),
        Effect.forkScoped,
      );
      expect(stand.calls[0]).toEqual([
        "createSession",
        { directory: "/w", agent: "build", permissions: rulesFor("default") },
      ]);

      yield* session.send({ text: "make a file" });
      expect(stand.calls.at(-1)).toEqual(["prompt", "ses_1", "make a file"]);

      stand.emit({
        type: "permission.asked",
        data: { id: "per_1", sessionID: "ses_1", action: "shell", resources: ["echo hi"] },
      });
      yield* Effect.sleep("20 millis");
      expect(seen[0]).toMatchObject({ type: "identity", agentSessionId: "ses_1" });
      const request = seen.find((event) => event.type === "request");
      expect(request).toMatchObject({ request: { id: "per_1", scopes: ["once", "always"] } });

      yield* session.respond("per_1" as never, {
        kind: "approval",
        decision: "allow",
        scope: "once",
      });
      yield* session.respond("per_1" as never, {
        kind: "approval",
        decision: "deny",
        scope: "once",
        message: "no",
      });
      expect(stand.calls.slice(-2)).toEqual([
        ["reply", "ses_1", "per_1", "once", undefined],
        ["reply", "ses_1", "per_1", "reject", "no"],
      ]);

      yield* session.setMode("plan");
      // A subagent has its parent's rules from when it started, so it is given the new ones too.
      expect(stand.calls.slice(-3)).toEqual([
        ["setPermissions", "ses_1", rulesFor("plan")],
        ["setPermissions", "ses_kid", rulesFor("plan")],
        ["setAgent", "ses_1", "plan"],
      ]);
      yield* session.steer({ text: "also this" });
      expect(stand.calls.at(-1)).toEqual(["prompt", "ses_1", "also this", "steer"]);
      yield* Fiber.interrupt(reading);
    }).pipe(Effect.scoped),
  );

  it.live("serves a thread with a temp folder of its own from a server of its own", () =>
    Effect.gen(function* () {
      const stand = standIn();
      const host = yield* hostWith(stand);
      const first = yield* Scope.make();
      yield* host
        .open({ threadId: THREAD, cwd: "/w/a", tmpDir: "/tmp/a" })
        .pipe(Scope.provide(first));
      yield* host.open({ threadId: "thr_2" as ThreadId, cwd: "/w/b", tmpDir: "/tmp/b" });
      yield* host.open({ threadId: "thr_3" as ThreadId, cwd: "/w/c" });
      yield* host.open({ threadId: "thr_4" as ThreadId, cwd: "/w/d" });
      // One `opencode serve` runs every session's commands in its own environment: two workers
      // on one machine share no temp folder only if each has a server whose `TMPDIR` is its own.
      expect(stand.started.map((each) => each.env["TMPDIR"])).toEqual([
        "/tmp/a",
        "/tmp/b",
        undefined,
      ]);
      // A thread's own server goes with its session; the shared one stays for the host.
      yield* Scope.close(first, Exit.void);
      expect(stand.stopped).toEqual([1]);
    }).pipe(Effect.scoped),
  );

  it.live("turns off the servers of OpenCode's own config that a session's lists leave out", () =>
    Effect.gen(function* () {
      const stand = standIn();
      const host = yield* hostWith(stand);
      const mcpServer = { name: "agent", url: "https://mcp.example.test/agent" };
      const inline = () =>
        (
          JSON.parse(stand.started.at(-1)!.env["OPENCODE_CONFIG_CONTENT"] ?? "{}") as {
            mcp?: object;
          }
        ).mcp;
      const off = { type: "remote", url: "https://docs.example.test/mcp", enabled: false };
      yield* host.open({
        threadId: THREAD,
        cwd: "/w",
        mcpServer,
        mcpAllowlist: [mcpServer.url],
      });
      expect(inline()).toEqual({
        agent: { type: "remote", url: mcpServer.url, enabled: true },
        docs: off,
      });
      yield* host.open({ threadId: THREAD, cwd: "/w", mcpDenylist: ["docs"] });
      expect(inline()).toEqual({ docs: off });

      stand.stubborn.on = true;
      const refused = yield* Effect.flip(
        host.open({ threadId: THREAD, cwd: "/v", mcpAllowlist: [] }),
      );
      expect(refused).toMatchObject({ _tag: "AgentUnavailable" });
      expect(refused.message).toContain("docs");
      // A denylist that names nothing narrows nothing: it runs on the shared server.
      const before = stand.started.length;
      yield* host.open({ threadId: THREAD, cwd: "/w", mcpDenylist: [] });
      expect(stand.started).toHaveLength(before);
    }).pipe(Effect.scoped),
  );

  it.live(
    "gives a thread's own server Gram's app tools and its MCP servers, the bearer by name",
    () =>
      Effect.gen(function* () {
        const stand = standIn();
        const host = yield* hostWith(stand);
        const mcp = {
          url: "http://127.0.0.1:4100/mcp",
          headers: { authorization: "Bearer thread-only" },
        };
        const shared = [
          { type: "http" as const, name: "docs", url: "https://mcp.example.test/docs" },
          { type: "stdio" as const, name: "lint", command: "lint-mcp", args: ["--stdio"] },
        ];
        yield* host.open({
          threadId: THREAD,
          cwd: "/w/a",
          tmpDir: "/tmp/a",
          mcp,
          sharedMcpServers: shared,
        });
        // A thread on this computer has no temp folder of its own: it still gets a server of its
        // own for its MCP servers, and one with none shares the profile's.
        yield* host.open({
          threadId: "thr_2" as ThreadId,
          cwd: "/w/b",
          mcp,
          sharedMcpServers: shared,
        });
        yield* host.open({ threadId: "thr_3" as ThreadId, cwd: "/w/c" });
        yield* host.open({ threadId: "thr_4" as ThreadId, cwd: "/w/d" });
        const [own, local, common] = stand.started;
        expect(stand.started).toHaveLength(3);
        expect(local!.env["OPENCODE_CONFIG_CONTENT"]).toContain("mcp.example.test/docs");
        expect(local!.env["GRAM_OPENCODE_MCP_AUTH"]).toBe("Bearer thread-only");
        const config = JSON.parse(own!.env["OPENCODE_CONFIG_CONTENT"]!) as { mcp: unknown };
        expect(config.mcp).toEqual({
          docs: { type: "remote", url: "https://mcp.example.test/docs", enabled: true },
          lint: { type: "local", command: ["lint-mcp", "--stdio"], enabled: true },
          gram: {
            type: "remote",
            url: mcp.url,
            headers: { authorization: "{env:GRAM_OPENCODE_MCP_AUTH}" },
            enabled: true,
          },
        });
        expect(own!.env["OPENCODE_CONFIG_CONTENT"]).not.toContain("thread-only");
        expect(own!.env["GRAM_OPENCODE_MCP_AUTH"]).toBe("Bearer thread-only");
        expect(common!.env["OPENCODE_CONFIG_CONTENT"]).toBeUndefined();
        expect(common!.env["GRAM_OPENCODE_MCP_AUTH"]).toBeUndefined();
        expect(SERVER_SECRETS).toContain("GRAM_OPENCODE_MCP_AUTH");
      }).pipe(Effect.scoped),
  );

  it.live("resumes a session, setting its rules again rather than making one", () =>
    Effect.gen(function* () {
      const stand = standIn();
      const host = yield* hostWith(stand);
      yield* host.open({
        threadId: THREAD,
        cwd: "/w",
        resumeId: "ses_old",
        permissionMode: "auto",
      });
      expect(stand.calls.map(([name]) => name)).toEqual(["getSession", "setPermissions"]);
      expect(stand.calls[1]).toEqual(["setPermissions", "ses_old", rulesFor("auto")]);
    }).pipe(Effect.scoped),
  );

  it.live(
    "says a session OpenCode doesn't have isn't there, rather than starting an empty one",
    () =>
      Effect.gen(function* () {
        const stand = standIn();
        const host = yield* hostWith(stand);
        const refused = yield* Effect.flip(
          host.open({ threadId: THREAD, cwd: "/w", resumeId: "ses_gone" }),
        );
        expect(refused).toMatchObject({ _tag: "AgentUnavailable", reason: "session-not-found" });
        expect(stand.calls.map(([name]) => name)).toEqual(["getSession"]);
      }).pipe(Effect.scoped),
  );

  it.live(
    "puts a new session's instructions before its first message only, and a resumed one's nowhere",
    () =>
      Effect.gen(function* () {
        const stand = standIn();
        const host = yield* hostWith(stand);
        const fresh = yield* host.open({
          threadId: THREAD,
          cwd: "/w",
          instructions: "Rules for B.",
        });
        yield* fresh.send({ text: "first" });
        yield* fresh.steer({ text: "second" });
        const resumed = yield* host.open({
          threadId: "thr_2" as ThreadId,
          cwd: "/w",
          resumeId: "ses_old",
          instructions: "Rules for B.",
        });
        yield* resumed.send({ text: "again" });
        expect(stand.calls.filter(([name]) => name === "prompt")).toEqual([
          ["prompt", "ses_1", "Rules for B.\n\n---\n\nfirst"],
          ["prompt", "ses_1", "second", "steer"],
          ["prompt", "ses_old", "again"],
        ]);
      }).pipe(Effect.scoped),
  );

  it.live(
    "starts one server a profile, with the key only in its env, and stops it on a change",
    () =>
      Effect.gen(function* () {
        const stand = standIn();
        const host = yield* hostWith(stand);
        const model = { agent: "opencode", model: "openai/gpt-5", profileId: PROFILE.id } as const;
        yield* host.open({ threadId: THREAD, cwd: "/w", model });
        yield* host.open({ threadId: THREAD, cwd: "/w", model });
        expect(stand.started).toHaveLength(1);
        const env = stand.started[0]!.env;
        expect(env[GATEWAY_KEY_ENV]).toBe("sk-or-test");
        expect(env["OPENCODE_CONFIG_CONTENT"]).not.toContain("sk-or-test");
        expect(stand.calls[0]).toMatchObject([
          "createSession",
          { model: { providerID: "gram", id: "openai/gpt-5" } },
        ]);
        yield* host.invalidateProfile!(PROFILE.id);
        expect(stand.stopped).toEqual([1]);
        const sessions = yield* host.listSessions!({ cwd: "/w" });
        expect(sessions).toEqual([
          { agentSessionId: "ses_1", title: "Fix it", updatedAt: 7, cwd: "/w" },
        ]);
      }).pipe(Effect.scoped),
  );

  it.live("starts one server for opens at once", () =>
    Effect.gen(function* () {
      const stand = standIn();
      const host = yield* hostWith(stand);
      yield* Effect.all(
        [host.open({ threadId: THREAD, cwd: "/w" }), host.open({ threadId: THREAD, cwd: "/v" })],
        { concurrency: "unbounded" },
      );
      expect(stand.started).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.live("refuses a mode OpenCode didn't take, saying so, and answers a session grant once", () =>
    Effect.gen(function* () {
      const stand = standIn();
      const host = yield* hostWith(stand);
      const session = yield* host.open({ threadId: THREAD, cwd: "/w" });
      stand.failPermissions.on = true;
      const error = yield* session.setMode("bypassPermissions").pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "ModeRefused", mode: "bypassPermissions" });
      // The rules it couldn't change are put back as the old mode's, and the agent with them.
      expect(stand.calls.slice(-2).map(([name, , rules]) => [name, rules])).toEqual([
        ["setPermissions", rulesFor("bypassPermissions")],
        ["setPermissions", rulesFor("default")],
      ]);
      yield* session.respond("per_1" as never, {
        kind: "approval",
        decision: "allow",
        scope: "session",
      });
      expect(stand.calls.at(-1)).toEqual(["reply", "ses_1", "per_1", "once", undefined]);
    }).pipe(Effect.scoped),
  );

  it.live("refuses a session whose writes and shell it would have to bound", () =>
    Effect.gen(function* () {
      const stand = standIn();
      const host = yield* hostWith(stand);
      const error = yield* host
        .open({ threadId: THREAD, cwd: "/w", confineWrites: true })
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "AgentUnavailable", agent: "opencode" });
      expect(stand.started).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.live("answers a command the gate lets through itself, and shows a push", () =>
    Effect.gen(function* () {
      const stand = standIn();
      const host = yield* hostWith(stand);
      const session = yield* host.open({
        threadId: THREAD,
        cwd: "/w",
        permissionMode: "bypassPermissions",
        outwardGate: "all",
      });
      const seen: Array<AgentEvent> = [];
      yield* session.events.pipe(
        Stream.runForEach((event) => Effect.sync(() => seen.push(event))),
        Effect.forkScoped,
      );
      const ask = (id: string, command: string) =>
        stand.emit({
          type: "permission.asked",
          data: { id, sessionID: "ses_1", action: "shell", resources: [command] },
        });
      ask("per_a", "npm test");
      ask("per_b", "git push origin main");
      yield* Effect.sleep("20 millis");
      expect(stand.calls).toContainEqual(["reply", "ses_1", "per_a", "once"]);
      const requests = seen.flatMap((event) =>
        event.type === "request" ? [event.request.id] : [],
      );
      expect(requests).toEqual(["per_b"]);
    }).pipe(Effect.scoped),
  );

  it.live(
    "shows a subagent's approval in its parent's thread and answers it under the subagent",
    () =>
      Effect.gen(function* () {
        const stand = standIn();
        const host = yield* hostWith(stand);
        const session = yield* host.open({ threadId: THREAD, cwd: "/w" });
        const seen: Array<AgentEvent> = [];
        yield* session.events.pipe(
          Stream.runForEach((event) => Effect.sync(() => seen.push(event))),
          Effect.forkScoped,
        );
        const ask = (id: string, sessionID: string) =>
          stand.emit({
            type: "permission.asked",
            data: { id, sessionID, action: "edit", resources: ["a.ts"] },
          });
        ask("per_child", "ses_child");
        ask("per_stranger", "ses_stranger");
        yield* Effect.sleep("20 millis");
        const requests = seen.flatMap((event) =>
          event.type === "request" ? [event.request.id] : [],
        );
        expect(requests).toEqual(["per_child"]);
        yield* session.respond("per_child" as never, {
          kind: "approval",
          decision: "allow",
          scope: "once",
        });
        expect(stand.calls.at(-1)).toEqual(["reply", "ses_child", "per_child", "once", undefined]);
      }).pipe(Effect.scoped),
  );

  it.live("keeps a subagent's card up past the turn, and opens a turn with its result", () =>
    Effect.gen(function* () {
      const stand = standIn();
      const host = yield* hostWith(stand);
      const session = yield* host.open({ threadId: THREAD, cwd: "/w" });
      const seen: Array<AgentEvent> = [];
      yield* session.events.pipe(
        Stream.runForEach((event) => Effect.sync(() => seen.push(event))),
        Effect.forkScoped,
      );
      const emit = (type: string, sessionID: string, data: object = {}) =>
        stand.emit({ type, data: { sessionID, ...data } });
      const tasks = () =>
        seen.flatMap((event) =>
          event.type === "backgroundTasks" ? [event.tasks.map((task) => task.description)] : [],
        );
      const statuses = () => seen.flatMap((e) => (e.type === "status" ? [e.status] : []));
      yield* session.send({ text: "go" });
      emit("session.execution.started", "ses_1");
      emit("session.created", "ses_a", { parentID: "ses_1", title: "tests" });
      emit("session.created", "ses_b", { parentID: "ses_a", title: "deeper" });
      emit("session.created", "ses_x", { parentID: "ses_other", title: "not ours" });
      emit("session.execution.started", "ses_a");
      stand.emit({
        type: "permission.asked",
        data: { id: "per_c", sessionID: "ses_child", action: "edit", resources: ["a.ts"] },
      });
      yield* Effect.sleep("20 millis");
      emit("session.execution.succeeded", "ses_1");
      yield* Effect.sleep("20 millis");
      expect(tasks()).toEqual([["tests"], ["tests", "deeper"]]);
      expect(statuses().at(-1)).toBe("awaitingApproval");
      expect(seen.filter((event) => event.type === "requestResolved")).toEqual([]);

      yield* session.interrupt;
      expect(stand.calls.slice(-3)).toEqual([
        ["interrupt", "ses_1"],
        ["interrupt", "ses_a"],
        ["interrupt", "ses_b"],
      ]);

      // OpenCode drops a stopped subagent's request without a word.
      emit("session.execution.interrupted", "ses_child");
      emit("session.execution.interrupted", "ses_b");
      emit("session.execution.succeeded", "ses_a");
      yield* Effect.sleep("20 millis");
      expect(tasks().at(-1)).toEqual([]);
      expect(statuses().at(-1)).toBe("idle");

      emit("session.execution.started", "ses_1");
      yield* Effect.sleep("20 millis");
      const starts = seen.flatMap((event) =>
        event.type === "chunk" && event.chunk.type === "start"
          ? [event.chunk.messageMetadata?.initiator]
          : [],
      );
      expect(starts).toEqual([undefined, "agent"]);
    }).pipe(Effect.scoped),
  );

  it.live("says OpenCode is unavailable when it isn't installed", () =>
    Effect.gen(function* () {
      const host = yield* makeOpenCodeHost({
        binary: Effect.fail(
          new AgentUnavailable({
            agent: "opencode",
            message: "OpenCode isn't installed",
          }),
        ),
        env: Effect.succeed({}),
        credentials: () => Effect.die("unused"),
        start: () => Promise.reject(new Error("unused")),
        newMessageId: () => "m" as MessageId,
      });
      const error = yield* host.open({ threadId: THREAD, cwd: "/w" }).pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "AgentUnavailable", agent: "opencode" });
    }).pipe(Effect.scoped),
  );
});

const model = (id: string, providerID: string, rest: Partial<OpenCodeModel> = {}) =>
  ({ id, providerID, name: id, ...rest }) as OpenCodeModel;

type Mode = Parameters<typeof rulesFor>[0];
const gatedShell = (mode: Mode) =>
  sessionRules(mode, "all").findLast((each) => each.action === "shell")?.effect;
const asked = (command: string, mode: Mode = "bypassPermissions") =>
  gateAllows(mode, "all", { action: "shell", resources: [command] });

const effect = (mode: Mode, action: string) =>
  rulesFor(mode).findLast((each) => each.action === action || each.action === "*")?.effect ?? "ask";

describe("OpenCode's rules", () => {
  it("runs commands unasked only when permissions are bypassed", () => {
    expect(effect("bypassPermissions", "shell")).toBe("allow");
    for (const mode of ["default", "auto", "acceptEdits"] as const)
      expect(effect(mode, "shell")).toBe("ask");
    expect(effect("dontAsk", "shell")).toBe("deny");
    expect(effect("dontAsk", "edit")).toBe("deny");
    expect(effect("dontAsk", "read")).toBe("allow");
    // An action none of the rules names, such as an MCP tool, falls to the first, catch-all rule.
    expect(effect("dontAsk", "github_create_issue")).toBe("deny");
    expect(effect("plan", "github_create_issue")).toBe("ask");
    expect(rulesFor("dontAsk")[0]).toEqual({ action: "*", resource: "*", effect: "deny" });
    expect(rulesFor("plan")[0]).toEqual({ action: "*", resource: "*", effect: "ask" });
  });

  it("lets plan read and nothing else", () => {
    for (const action of ["edit", "write", "shell"]) expect(effect("plan", action)).toBe("deny");
    expect(effect("plan", "read")).toBe("allow");
    expect(effect("acceptEdits", "edit")).toBe("allow");
    for (const mode of ["default", "auto", "acceptEdits", "dontAsk", "plan"] as const)
      expect(effect(mode, "subagent")).toBe("allow");
  });

  it("asks about every command while a push gate is on, and lets through what it doesn't ask about", () => {
    expect(gatedShell("bypassPermissions")).toBe("ask");
    expect(gatedShell("dontAsk")).toBe("deny");
    expect(asked("npm test")).toBe(true);
    expect(asked("git push origin main")).toBe(false);
    expect(asked("npm test", "default")).toBe(false);
    expect(gateAllows("bypassPermissions", undefined, { action: "shell", resources: ["ls"] })).toBe(
      false,
    );
  });
});

describe("OpenCode's models and config", () => {
  it("offers every maker's tool-using models but Anthropic's", () => {
    const offered = agentModels([
      model("gpt-5", "openai", { variants: [{ id: "high" }, { id: "fast" }] }),
      model("claude-sonnet-4-5", "anthropic"),
      model("anthropic/claude-opus", "openrouter"),
      model("no-tools", "openai", { capabilities: { tools: false } }),
      model("old", "openai", { status: "deprecated" }),
    ]);
    expect(offered).toEqual([
      { id: "openai/gpt-5", displayName: "gpt-5", supportsEffort: true, efforts: ["high"] },
    ]);
    expect(isAnthropic({ id: "claude-3", providerID: "github-copilot" })).toBe(true);
  });

  it("points a gateway profile's config at its URL, naming the key's env var and no Anthropic model", () => {
    const config = JSON.parse(
      gatewayConfig({ profile: PROFILE, key: Redacted.make("sk-or-test") }),
    );
    expect(config).toEqual({
      model: "gram/openai/gpt-5",
      providers: {
        gram: {
          name: "OpenRouter",
          env: [GATEWAY_KEY_ENV],
          package: "@opencode/ai/providers/openai-compatible",
          settings: { baseURL: "https://openrouter.ai/api/v1" },
          models: {
            "openai/gpt-5": { name: "GPT-5", limit: { context: 400_000 } },
            "moonshotai/kimi-k2": { name: "Kimi K2" },
          },
        },
      },
    });
  });

  it("prices a gateway model the gateway lists prices for, cached input included", () => {
    const config = JSON.parse(
      gatewayConfig({
        profile: {
          id: "xai" as ProfileId,
          name: "xAI",
          baseURL: XAI_BASE_URL,
          kind: "xai",
          keyRef: "profile:xai",
          models: [
            {
              id: "grok-4.7",
              name: "grok-4.7",
              price: { input: 2, cachedInput: 0.5, output: 6 },
            },
          ],
        },
        key: Redacted.make("xai-test"),
      }),
    );
    expect(config.providers.gram.models["grok-4.7"].cost).toEqual({
      input: 2,
      output: 6,
      cache: { read: 0.5 },
    });
  });

  it("reads a model id as OpenCode's provider and model", () => {
    expect(modelRefFor({ agent: "opencode", model: "openai/gpt-5" })).toEqual({
      providerID: "openai",
      id: "gpt-5",
    });
    expect(modelRefFor({ agent: "opencode", model: "plain" })).toBeUndefined();
    expect(modelRefFor(undefined)).toBeUndefined();
  });
});

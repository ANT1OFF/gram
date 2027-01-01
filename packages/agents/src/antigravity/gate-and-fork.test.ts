import { describe, expect, it } from "vitest";

import type { Json } from "../acp/json.ts";
import { APP, connectorCall, fakeAgent, SESSION_NEW, turn } from "../testing/antigravity-agent.ts";
import { autoAnswer, toolFor } from "./extensions.ts";

const withModes = (values: ReadonlyArray<string>): Json => ({
  ...SESSION_NEW,
  configOptions: [
    ...SESSION_NEW.configOptions,
    { id: "mode", currentValue: "default", options: values.map((value) => ({ value })) },
  ],
});

const answer = (call: Json, mode: "auto" | "default" | "bypassPermissions" | "dontAsk") =>
  autoAnswer(mode, "all", call, ["/w"], APP);

const named = (server: string, tool: string, input: unknown) =>
  toolFor("call_mcp_tool", { ServerName: server, ToolName: tool, Arguments: input }, APP);

const modeOf = async (values: ReadonlyArray<string>) => {
  const agent = fakeAgent({ newResult: withModes(values) });
  const events = await turn(agent, { permissionMode: "auto" });
  return {
    sent: agent.calls
      .filter((call) => call.method === "session/set_mode")
      .map((call) => call.params["modeId"]),
    asked: events.some((event) => event.type === "request"),
  };
};

const helpers = (tool: string): Json => ({
  ...connectorCall(APP, tool, {}),
  toolCallId: "db799e53-2678-41d0-aa1b-f56d42d5436f:call",
});

const manage = (Action: string): Json => ({
  name: "manage_task",
  kind: "other",
  rawInput: { Action, TaskId: "t", Input: "git push\n" },
});

const ungatedTyping = (mode: "auto" | "default" | "plan" | "acceptEdits" | "bypassPermissions") =>
  autoAnswer(mode, undefined, manage("send_input"), ["/w"], APP);

describe("Antigravity under the outward gate", () => {
  it("shows every connector call's card under the outward gate, in every mode that asks", async () => {
    for (const permissionMode of ["bypassPermissions", "auto", "acceptEdits", "default"] as const) {
      const agent = fakeAgent({ asksAbout: connectorCall("linear", "save_issue", { title: "x" }) });
      const events = await turn(agent, { permissionMode, outwardGate: "all" });
      const asked = events.find((event) => event.type === "request");
      expect(asked, permissionMode).toMatchObject({
        request: { toolName: "mcp__linear__save_issue", input: { title: "x" } },
      });
    }
  });

  it("won't open under the outward gate on an agy that can act without asking", async () => {
    await expect(turn(fakeAgent({ version: "1.5.23" }), { outwardGate: "all" })).rejects.toThrow(
      /Update Antigravity to 1\.6\.0/,
    );
    const ungated = await turn(fakeAgent({ version: "1.5.23" }), {});
    expect(ungated.some((event) => event.type === "request")).toBe(true);
  });

  it("lets Gram's own app tools through by the server they are on, never one that calls itself gram", () => {
    expect(answer(connectorCall(APP, "set_title", {}), "default")).toBe("allow");
    expect(answer(connectorCall("gram", "set_title", {}), "bypassPermissions")).toBeUndefined();
    expect(answer({ ...connectorCall("x", "y", {}), kind: "read" }, "auto")).toBeUndefined();
    expect(answer({ name: "mcp_linear_save_issue" }, "bypassPermissions")).toBeUndefined();
    expect(answer({ name: "call_mcp_tool", kind: "other" }, "bypassPermissions")).toBeUndefined();
    expect(answer(connectorCall("linear", "save_issue", {}), "dontAsk")).toBe("deny");
    expect(
      autoAnswer("bypassPermissions", undefined, connectorCall("x", "y", {}), ["/w"], APP),
    ).toBe("allow");
  });

  it("keeps the tools that speak for the main agent from its helpers", () => {
    for (const tool of ["wrap_up", "message_user"]) {
      expect(answer(connectorCall(APP, tool, {}), "default"), tool).toBe("allow");
      expect(answer(helpers(tool), "bypassPermissions"), tool).toBe("deny");
    }
    expect(answer(helpers("set_title"), "default")).toBe("allow");
  });

  it("names a connector's call by its server and tool", () => {
    expect(named(APP, "set_title", { title: "x" })).toEqual({
      name: "mcp__gram__set_title",
      input: { title: "x" },
    });
    expect(named("my server", "send", { to: "a" })).toEqual({
      name: "mcp__my_server__send",
      input: { to: "a" },
    });
    expect(named("gram", "set_title", {}).name).toBe("mcp__x-gram__set_title");
    expect(named("linear", "send", '{"to":"a"}').input).toEqual({ Arguments: '{"to":"a"}' });
  });

  it("asks in Auto where Antigravity offers no auto mode, instead of failing to start", async () => {
    expect(await modeOf(["default", "accept-edits", "plan"])).toEqual({
      sent: ["default"],
      asked: true,
    });
    expect((await modeOf(["default", "accept-edits", "auto", "plan"])).sent).toEqual(["auto"]);
  });
});

describe("typing into a running command", () => {
  it("shows its card under the gate in every mode, and lets a look or a stop through", () => {
    for (const mode of ["auto", "default", "bypassPermissions"] as const) {
      expect(answer(manage("send_input"), mode), mode).toBeUndefined();
      expect(answer(manage("SEND_INPUT"), mode), mode).toBeUndefined();
      for (const action of ["list", "status", "kill"])
        expect(answer(manage(action), mode), action).toBe("allow");
    }
    expect(answer(manage("send_input"), "dontAsk")).toBe("deny");
  });

  it("asks without a gate wherever a command would", () => {
    for (const mode of ["default", "plan", "acceptEdits"] as const)
      expect(ungatedTyping(mode), mode).toBeUndefined();
    for (const mode of ["auto", "bypassPermissions"] as const)
      expect(ungatedTyping(mode), mode).toBe("allow");
  });
});

describe("forking an Antigravity session", () => {
  it("gives a finished reply an id to fork at", async () => {
    const events = await turn(fakeAgent());
    const ids = events.flatMap((event) =>
      event.type === "chunk" && event.chunk.type === "message-metadata"
        ? [event.chunk.messageMetadata]
        : [],
    );
    expect(ids).toContainEqual({ agentMessageIds: ["m1"] });
  });

  it("forks a session into one of its own, in the thread's mode and model", async () => {
    const capabilities = { sessionCapabilities: { resume: {}, fork: {} } };
    const agent = fakeAgent({ capabilities });
    const events = await turn(agent, {
      resumeId: "source",
      fork: true,
      permissionMode: "plan",
      model: { agent: "antigravity", model: "gemini-4-carbon" },
    });
    expect(agent.calls.find((call) => call.method === "session/fork")?.params).toMatchObject({
      sessionId: "source",
    });
    expect(agent.calls.some((call) => call.method === "session/resume")).toBe(false);
    for (const method of ["session/set_mode", "session/set_config_option", "session/prompt"])
      expect(agent.calls.find((call) => call.method === method)?.params["sessionId"], method).toBe(
        "forked-session",
      );
    expect(events.find((event) => event.type === "identity")).toMatchObject({
      agentSessionId: "forked-session",
    });
  });

  it("won't fork past the point asked for, or on an agy without forks, nor append to the source", async () => {
    const capabilities = { sessionCapabilities: { resume: {}, fork: {} } };
    const at = { resumeId: "source", fork: true, resumeAt: "m1" };
    const cases = [
      { agent: fakeAgent(), open: { ...at, forkAtEnd: true }, says: /can't fork a session/ },
      { agent: fakeAgent({ capabilities }), open: at, says: /has gone on since/ },
    ];
    for (const { agent, open, says } of cases) {
      await expect(turn(agent, open)).rejects.toMatchObject({
        reason: "session-not-found",
        message: expect.stringMatching(says),
      });
      const asked = agent.calls.map((call) => call.method);
      expect(asked).not.toContain("session/resume");
      expect(asked).not.toContain("session/fork");
    }
    const agent = fakeAgent({ capabilities });
    await turn(agent, { ...at, forkAtEnd: true });
    expect(agent.calls.map((call) => call.method)).toContain("session/fork");
  });
});

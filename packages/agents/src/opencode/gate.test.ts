import type { PermissionMode } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import {
  connectorTool,
  connectorToolName,
  savedPastGate,
  sessionRules,
  verdictOn,
  type OpenCodeGate,
  type OpenCodeRules,
} from "./gate.ts";

const MODES: ReadonlyArray<PermissionMode> = [
  "default",
  "acceptEdits",
  "auto",
  "plan",
  "bypassPermissions",
  "dontAsk",
];
const FULL: OpenCodeGate = { outward: "all", connectors: true };
const SERVERS = ["gram", "mail", "my ext.a", "gram_message"];

const effect = (rules: OpenCodeRules, action: string) =>
  sessionRules(rules).findLast(
    (each) =>
      each.resource === "*" && new RegExp(`^${each.action.replaceAll("*", ".*")}$`).test(action),
  )?.effect ?? "ask";

const verdict = (
  action: string,
  resources: ReadonlyArray<string>,
  mode: PermissionMode = "bypassPermissions",
  gate: OpenCodeGate = FULL,
  more: { helper?: boolean; granted?: boolean } = {},
) =>
  verdictOn({
    permission: { action, resources },
    mode,
    gate,
    connector: connectorTool(action, SERVERS, true),
    helper: more.helper === true,
    granted: more.granted === true,
  });

describe("the rules of a gated OpenCode session", () => {
  it("leave no command or connector to run unasked in any mode", () => {
    for (const gate of [
      FULL,
      { outward: "irreversible" },
      { connectors: true },
      { logs: true },
    ] as const)
      for (const mode of MODES)
        for (const action of ["shell", "mail_send"])
          expect(effect({ mode, gate }, action), `${mode} ${action}`).not.toBe("allow");
    expect(effect({ mode: "bypassPermissions", gate: {} }, "shell")).toBe("allow");
    expect(effect({ mode: "bypassPermissions", gate: {} }, "mail_send")).toBe("allow");
  });

  it("never offer OpenCode's own scheduling and session tools, which run without asking", () => {
    for (const gate of [FULL, {}])
      for (const mode of MODES)
        for (const action of ["automation_create", "opencode_session_create"])
          expect(effect({ mode, gate, appTools: true }, action)).toBe("deny");
  });

  it("let the agent ask the user only where that is wanted", () => {
    expect(effect({ mode: "bypassPermissions", gate: FULL, asks: true }, "question")).toBe("allow");
    expect(effect({ mode: "bypassPermissions", gate: FULL }, "question")).toBe("deny");
    expect(effect({ mode: "dontAsk", gate: {}, asks: true }, "question")).toBe("deny");
  });

  it("let a session use its other folders, but not where it may use none", () => {
    const folders = ["/tmp/mine"];
    const allowed = { action: "external_directory", resource: "/tmp/mine/*", effect: "allow" };
    expect(sessionRules({ mode: "default", gate: FULL, folders })).toContainEqual(allowed);
    expect(sessionRules({ mode: "dontAsk", gate: FULL, folders })).not.toContainEqual(allowed);
  });

  it("let a side chat read and search, and nothing else", () => {
    const readOnly = { mode: "bypassPermissions", gate: {}, readOnly: true, asks: true } as const;
    for (const action of ["automation_*", "opencode_*"])
      expect(sessionRules(readOnly)).toContainEqual({ action, resource: "*", effect: "deny" });
    for (const action of ["read", "glob", "grep"]) expect(effect(readOnly, action)).toBe("allow");
    for (const action of [
      "shell",
      "edit",
      "webfetch",
      "mail_send",
      "question",
      "subagent",
      "external_directory",
    ])
      expect(effect(readOnly, action)).toBe("deny");
  });
});

const named = (action: string) => {
  const found = connectorTool(action, SERVERS, true);
  return found === undefined ? undefined : [connectorToolName(found), found.own];
};

const past = (action: string, resource: string, gate: OpenCodeGate = FULL) =>
  savedPastGate({ action, resource }, gate, SERVERS, true);

describe("naming an MCP tool", () => {
  it("splits it at the session's longest server that fits, as OpenCode spells it", () => {
    expect(named("mail_send_now")).toEqual(["mcp__mail__send_now", false]);
    expect(named("my_ext_a_send")).toEqual(["mcp__my_ext_a__send", false]);
    expect(named("gram_wrap_up")).toEqual(["mcp__gram__wrap_up", true]);
    // Another server's tool never passes for one of Gram's.
    expect(named("gram_message_user")).toEqual(["mcp__gram_message__user", false]);
    expect(named("later_added")).toEqual(["mcp__later__added", false]);
    for (const own of ["shell", "external_directory", "webfetch"])
      expect(named(own)).toBeUndefined();
  });

  it("takes a server named like Gram's for the user's when Gram serves none", () => {
    expect(connectorTool("gram_wrap_up", ["gram"], false)?.own).toBe(false);
  });
});

describe("answering a request", () => {
  it("asks before pushes and connector calls once each, whatever mode or earlier answer", () => {
    for (const mode of ["default", "acceptEdits", "auto", "bypassPermissions"] as const)
      for (const [action, resource] of [
        ["shell", "git push origin main"],
        ["shell", "gh pr merge 4"],
        ["mail_send", "*"],
        ["unknown_tool", "*"],
      ] as const)
        expect(verdict(action, [resource], mode, FULL, { granted: true })).toEqual({
          kind: "ask",
          scopes: ["once"],
        });
    expect(verdict("shell", ["npm test", "git push"]).kind).toBe("ask");
    expect(verdict("shell", []).kind).toBe("ask");
  });

  it("runs what the mode would have, and asks what it would have asked", () => {
    expect(verdict("shell", ["npm test"]).kind).toBe("allow");
    expect(verdict("todowrite", ["*"]).kind).toBe("allow");
    expect(verdict("shell", ["npm test"], "default")).toEqual({
      kind: "ask",
      scopes: ["once", "session"],
    });
    expect(verdict("shell", ["npm test"], "default", FULL, { granted: true }).kind).toBe("allow");
    expect(verdict("shell", ["npm test"], "default", {})).toEqual({
      kind: "ask",
      scopes: ["once", "session", "always"],
    });
    expect(verdict("shell", ["ls"], "plan").kind).toBe("refuse");
    expect(
      verdict("shell", ["git push"], "bypassPermissions", { outward: "irreversible" }).kind,
    ).toBe("allow");
    expect(
      verdict("shell", ["git push -f"], "bypassPermissions", { outward: "irreversible" }).kind,
    ).toBe("ask");
    for (const outward of ["all", "irreversible"] as const) {
      expect(verdict("mail_send", ["*"], "bypassPermissions", { outward })).toEqual({
        kind: "ask",
        scopes: ["once", "session"],
      });
      expect(
        verdict("mail_send", ["*"], "bypassPermissions", { outward }, { granted: true }).kind,
      ).toBe("allow");
      expect(verdict("mail_send", ["*"], "dontAsk", { outward }).kind).toBe("refuse");
    }
    expect(verdict("mail_send", ["*"], "bypassPermissions", {}).kind).toBe("allow");
  });

  it("answers for Gram's own tools, and keeps the main agent's from its subagents", () => {
    for (const mode of MODES) expect(verdict("gram_set_title", ["*"], mode).kind).toBe("allow");
    expect(verdict("gram_wrap_up", ["*"]).kind).toBe("allow");
    expect(verdict("gram_wrap_up", ["*"], "auto", FULL, { helper: true }).kind).toBe("refuse");
  });
});

describe("what OpenCode has saved for the project", () => {
  it("matters where it would answer in the gate's place", () => {
    expect(past("shell", "git push *")).toBe("user");
    expect(past("shell", "*")).toBe("user");
    expect(past("shell", "npm test *")).toBeUndefined();
    expect(past("mail_send", "*")).toBe("user");
    expect(past("mail_send", "*", { outward: "all" })).toBe("user");
    expect(past("mail_send", "*", { logs: true })).toBeUndefined();
    expect(past("mail_*", "*", { outward: "all" })).toBe("user");
    expect(past("edit", "*")).toBeUndefined();
    expect(past("gram_wrap_up", "*")).toBe("gram");
    expect(past("shell", "git push *", { logs: true })).toBe("user");
    expect(past("shell", "git push *", {})).toBeUndefined();
  });
});

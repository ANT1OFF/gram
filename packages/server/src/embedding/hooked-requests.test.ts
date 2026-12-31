import { describe, expect, it } from "vitest";
import { endpointFrom, ServerConfig } from "../config.ts";
import { requestActions } from "./hooked-requests.ts";

const shellDetail = (input: object) =>
  requestActions({ toolName: "Bash", input: { command: "git push", ...input } })[0]?.detail;

const promptDetail = (description: string) =>
  requestActions({
    toolName: "mcp__my__bank__elicitation",
    input: { server: "bank" },
    description,
  })[0]?.detail;

describe("requestActions", () => {
  it("asks about each outward thing a shell command does", () => {
    expect(
      requestActions({ toolName: "Bash", input: { command: "git push && gh pr create --fill" } }),
    ).toEqual([
      { action: "push", detail: { command: "git push && gh pr create --fill" } },
      { action: "pr.open", detail: { command: "git push && gh pr create --fill" } },
    ]);
  });

  it("asks about a push that rewrites or deletes the remote's history as a force push", () => {
    for (const command of [
      "git push --force origin feat",
      "git push -f",
      "git push --force-with-lease",
      "git push origin +HEAD:feat",
      "git push origin :feat",
      "bash -c 'git push --delete origin feat'",
      "git -c remote.origin.mirror=true push",
      "git config remote.origin.push '+refs/heads/*:refs/heads/*' && git push origin feat",
    ])
      expect(requestActions({ toolName: "Bash", input: { command } })).toEqual([
        { action: "push", detail: { command, force: true } },
      ]);
    expect(
      requestActions({ toolName: "Bash", input: { command: "git push origin HEAD:feat" } }),
    ).toEqual([{ action: "push", detail: { command: "git push origin HEAD:feat" } }]);
  });

  it("says how else a command runs, so a yes to it is for that way alone", () => {
    const plain = shellDetail({
      timeout: 5,
      description: "Push it",
      dangerouslyDisableSandbox: false,
    });
    expect(plain).toEqual({ command: "git push" });
    const ways = [
      { dangerouslyDisableSandbox: true },
      { cwd: "/a" },
      { cwd: "/b" },
      { env: { A: "secret" } },
    ];
    const each = ways.map(shellDetail);
    expect(new Set([plain, ...each].map((one) => JSON.stringify(one))).size).toBe(5);
    expect(JSON.stringify(each)).not.toContain("secret");
  });

  it("asks about a connector's call, and not about Gram's own tools", () => {
    expect(
      requestActions({ toolName: "mcp__tracker__create_issue", input: { title: "Bug" } }),
    ).toEqual([
      {
        action: "connector.call",
        detail: {
          server: "tracker",
          tool: "create_issue",
          input: { title: "Bug" },
          toolName: "mcp__tracker__create_issue",
        },
      },
    ]);
    expect(requestActions({ toolName: "mcp__gram__set_title", input: {} })).toEqual([]);
    // A connector whose name only begins like Gram's own server is still a connector.
    expect(requestActions({ toolName: "mcp__gram__x__send", input: {} })).toMatchObject([
      { action: "connector.call", detail: { server: "gram", tool: "x__send" } },
    ]);
    expect(endpointFrom("https://example.test/x#part", undefined)).toBeUndefined();
  });

  it("tells one prompt of a connector from another, without its words", () => {
    expect(promptDetail("Read the balance?")).toEqual(promptDetail("Read the balance?"));
    expect(promptDetail("Read the balance?")).not.toEqual(promptDetail("Send 10,000?"));
    expect(JSON.stringify(promptDetail("Send 10,000?"))).not.toContain("10,000");
  });

  it("leaves every other request an ordinary card", () => {
    expect(requestActions({ toolName: "Bash", input: { command: "npm test" } })).toEqual([]);
    expect(requestActions({ toolName: "Edit", input: { file_path: "a.ts" } })).toEqual([]);
    expect(requestActions({ toolName: "Bash", input: {} })).toEqual([]);
  });
});

describe("embedding endpoints in the server's config", () => {
  it("tells an endpoint that was given and can't be used from one that wasn't given", () => {
    // A mistyped hook must refuse, not turn itself off, so the two are kept apart.
    expect(
      ServerConfig.fromEnv({ GRAM_DECISION_HOOK_URL: "decisions.internal:8443/hook" }).decisionHook,
    ).toBe("unusable");
    expect(
      ServerConfig.fromEnv({
        GRAM_EVENT_SINK_URL: "https://sink.example.test/",
        GRAM_EVENT_SINK_TOKEN: "bad token",
      }).eventSink,
    ).toBe("unusable");
    expect(ServerConfig.fromEnv({ GRAM_DECISION_HOOK_URL: " " }).decisionHook).toBeUndefined();
  });

  it("are absent unless a whole http(s) URL without credentials is given", () => {
    expect(ServerConfig.fromEnv({}).decisionHook).toBeUndefined();
    expect(ServerConfig.fromEnv({}).eventSink).toBeUndefined();
    expect(endpointFrom("ftp://example.test/x", "t")).toBeUndefined();
    expect(endpointFrom("not a url", "t")).toBeUndefined();
    expect(endpointFrom("https://user:secret@example.test/x", undefined)).toBeUndefined();
    expect(endpointFrom("https://example.test/x", "a\nb")).toBeUndefined();
    expect(endpointFrom("https://example.test/x", "a b")).toBeUndefined();
    expect(
      ServerConfig.fromEnv({
        GRAM_DECISION_HOOK_URL: "https://policy.example.test/decide",
        GRAM_DECISION_HOOK_TOKEN: "abc",
        GRAM_EVENT_SINK_URL: "http://sink.internal:8080/events",
      }),
    ).toMatchObject({
      decisionHook: { url: "https://policy.example.test/decide", token: "abc" },
      eventSink: { url: "http://sink.internal:8080/events" },
    });
  });
});

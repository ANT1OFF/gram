import { AgentUnavailable, MessageId, ThreadId, type SessionMcpServer } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import { makeAntigravityHost } from "../antigravity/session.ts";
import type { OpenSessionOptions } from "../host.ts";
import { sharedServersFor } from "../mcp-lists.ts";
import type { AcpConnection, StartAcpAgent } from "./connection.ts";
import { mcpServersOf, withoutServerConfig } from "./session.ts";

const DOCS: SessionMcpServer = { type: "http", name: "docs", url: "https://mcp.example.test/docs" };
const LINT: SessionMcpServer = {
  type: "stdio",
  name: "lint",
  command: "lint-mcp",
  args: ["--stdio"],
};
const APP = { url: "http://127.0.0.1:4100/mcp", headers: { authorization: "Bearer thread" } };

const options = (more: Partial<OpenSessionOptions> = {}): OpenSessionOptions => ({
  threadId: ThreadId.make("t"),
  cwd: "/work",
  sharedMcpServers: [DOCS, LINT],
  ...more,
});

describe("the shared servers a host gives a session", () => {
  it("leave a name to Gram's app tools and to the session's profile or machine server", () => {
    expect(
      sharedServersFor(
        {
          sharedMcpServers: [{ ...DOCS, name: "Gram0A1B" }, LINT, { ...DOCS, name: "kb" }],
          mcpServer: { name: "LINT", url: "https://machine.example.test/mcp" },
        },
        ["gram0a1b"],
      ).map((server) => server.name),
    ).toEqual(["kb"]);
  });
});

describe("an ACP agent's error on opening", () => {
  it("names a server rather than echo its address, command, arguments or header values", () => {
    const servers = mcpServersOf(
      options({ mcp: APP, sharedMcpServers: [DOCS, { ...LINT, args: ["--root", "/srv/x"] }] }),
      "gram",
    );
    const echoed = new AgentUnavailable({
      agent: "antigravity",
      message: `Couldn't start: bad config ${JSON.stringify(servers)}`,
    });
    const said = withoutServerConfig(echoed, servers).message;
    for (const value of [APP.url, "Bearer thread", DOCS.url, "lint-mcp", "/srv/x"])
      expect(said).not.toContain(value);
    expect(said).toContain("<docs>");
  });
});

describe("an ACP session's MCP servers", () => {
  it("are Gram's app tools, the session's one server and the shared ones, as ACP takes them", () => {
    expect(
      mcpServersOf(
        options({
          mcp: APP,
          mcpServer: { name: "machine", url: "https://machine.example.test" },
        }),
        "gram",
      ),
    ).toEqual([
      {
        type: "http",
        name: "gram",
        url: APP.url,
        headers: [{ name: "authorization", value: "Bearer thread" }],
      },
      { type: "http", name: "machine", url: "https://machine.example.test", headers: [] },
      { type: "http", name: "docs", url: DOCS.url, headers: [] },
      { name: "lint", command: "lint-mcp", args: ["--stdio"], env: [] },
    ]);
  });

  it("are exactly what they were before for a session given no shared servers", () => {
    const machine = { name: "machine", url: "https://machine.example.test" };
    expect(
      mcpServersOf({ threadId: ThreadId.make("t"), cwd: "/work", mcpServer: machine }, "gram"),
    ).toEqual([{ type: "http", name: "machine", url: machine.url, headers: [] }]);
  });

  it("reach Antigravity's session/new, in the home Gram owns", async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const start = (_: StartAcpAgent): AcpConnection => ({
      request: async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params });
        return method === "session/new" ? { sessionId: "s" } : {};
      },
      notify: () => {},
      ended: new Promise(() => {}),
      pid: 1,
      stop: async () => {},
    });
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = yield* makeAntigravityHost({
            binary: Effect.succeed("agy"),
            env: Effect.succeed({}),
            args: Effect.succeed(["--gemini-dir", "/data/antigravity-owned-home/.gemini"]),
            start,
            newMessageId: () => MessageId.make("m1"),
          });
          yield* host.open(options());
        }),
      ),
    );
    const opened = calls.find((call) => call.method === "session/new")?.params;
    expect(opened?.["mcpServers"]).toEqual([
      { type: "http", name: "docs", url: DOCS.url, headers: [] },
      { name: "lint", command: "lint-mcp", args: ["--stdio"], env: [] },
    ]);
  });
});

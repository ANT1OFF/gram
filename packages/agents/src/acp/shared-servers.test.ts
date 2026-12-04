import { MessageId, ThreadId, type SessionMcpServer } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import { makeAntigravityHost } from "../antigravity/session.ts";
import type { OpenSessionOptions } from "../host.ts";
import { sharedServersFor } from "../mcp-lists.ts";
import type { AcpConnection, StartAcpAgent } from "./connection.ts";
import { mcpServersOf } from "./session.ts";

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

const names = (more: Partial<OpenSessionOptions>, toolSearch = false) =>
  sharedServersFor(options(more), { taken: ["gram"], toolSearch }).map((server) => server.name);

describe("the shared servers a session takes", () => {
  it("are all of them for a plain session", () => {
    expect(names({})).toEqual(["docs", "lint"]);
  });

  it("are none for a confined session or a memory update", () => {
    expect(names({ confineWrites: true })).toEqual([]);
    expect(names({ dreamFilesOnly: true })).toEqual([]);
  });

  it("follow the workspace's allow and deny lists, by name or address, a deny winning", () => {
    expect(names({ mcpAllowlist: [] })).toEqual([]);
    expect(names({ mcpAllowlist: ["lint"] })).toEqual(["lint"]);
    expect(names({ mcpAllowlist: ["https://mcp.example.test/*"] })).toEqual(["docs"]);
    expect(names({ mcpDenylist: ["https://mcp.example.test/*"] })).toEqual(["lint"]);
    expect(names({ mcpAllowlist: ["docs", "lint"], mcpDenylist: ["docs"] })).toEqual(["lint"]);
  });

  it("are none for an orchestrator on its default connectors, unless the agent has tool search", () => {
    expect(names({ mcpNoneWithoutToolSearch: true })).toEqual([]);
    expect(names({ mcpNoneWithoutToolSearch: true }, true)).toEqual(["docs", "lint"]);
  });

  it("leave a name to Gram's own server and to the session's profile or machine server", () => {
    expect(
      names({
        sharedMcpServers: [{ ...DOCS, name: "Gram" }, LINT],
        mcpServer: { name: "LINT", url: "https://machine.example.test/mcp" },
      }),
    ).toEqual([]);
  });
});

describe("an ACP session's MCP servers", () => {
  it("are Gram's app tools, the session's one server and the shared ones, as ACP takes them", () => {
    expect(
      mcpServersOf(
        options({ mcp: APP, mcpServer: { name: "machine", url: "https://machine.example.test" } }),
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

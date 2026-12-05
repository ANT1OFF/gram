import { ThreadId, type SessionMcpServer } from "@gram/contracts";
import { describe, expect, it } from "vitest";
import { openCodeMcpFor } from "./mcp.ts";

const SEARCH: SessionMcpServer = {
  type: "stdio",
  name: "search",
  command: "search-mcp",
  args: ["--stdio"],
  env: { SEARCH_TOKEN: "synthetic-value-6f1c2a" },
};
const PROXIED: SessionMcpServer = {
  type: "http",
  name: "docs",
  url: "http://127.0.0.1:4100/mcp/shared/docs",
  headers: { authorization: "Bearer session-token" },
};
const LINT: SessionMcpServer = { type: "stdio", name: "lint", command: "lint-mcp", args: [] };

describe("the shared servers OpenCode is given", () => {
  it("never carry a value or a proxy token, which OpenCode would hand every program it starts", () => {
    const mcp = openCodeMcpFor({
      threadId: ThreadId.make("t"),
      cwd: "/work",
      sharedMcpServers: [SEARCH, PROXIED, LINT],
    });
    expect(Object.keys(mcp?.servers ?? {})).toEqual(["lint"]);
    expect(JSON.stringify(mcp)).not.toContain("synthetic-value-6f1c2a");
    expect(JSON.stringify(mcp)).not.toContain("session-token");
  });
});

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
const LINT: SessionMcpServer = { type: "stdio", name: "lint", command: "lint-mcp", args: [] };

describe("the shared servers OpenCode is given", () => {
  it("never carry a value, which OpenCode would hand every program it starts", () => {
    const mcp = openCodeMcpFor({
      threadId: ThreadId.make("t"),
      cwd: "/work",
      sharedMcpServers: [SEARCH, LINT],
    });
    expect(Object.keys(mcp?.servers ?? {})).toEqual(["lint"]);
    expect(JSON.stringify(mcp)).not.toContain("synthetic-value-6f1c2a");
  });
});

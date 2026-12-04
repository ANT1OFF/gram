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
const opened = { threadId: ThreadId.make("t"), cwd: "/work", sharedMcpServers: [SEARCH, LINT] };

describe("the shared servers OpenCode is given", () => {
  it("carry a server's values inline, in the config its shell starts without", () => {
    const mcp = openCodeMcpFor(opened, "linux");
    expect(mcp?.servers["search"]).toEqual({
      type: "local",
      command: ["search-mcp", "--stdio"],
      environment: { SEARCH_TOKEN: "synthetic-value-6f1c2a" },
      enabled: true,
    });
    expect(mcp?.env).toEqual({});
  });

  it("leave out a server with values on Windows, where no wrapper keeps them from the shell", () => {
    expect(Object.keys(openCodeMcpFor(opened, "win32")?.servers ?? {})).toEqual(["lint"]);
  });
});

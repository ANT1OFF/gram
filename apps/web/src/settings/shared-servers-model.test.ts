import type { SharedMcpServer } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import {
  agentsText,
  draftFromPaste,
  readPaste,
  shellWords,
  withAgent,
} from "./shared-servers-model";

const DOCS: SharedMcpServer = {
  name: "docs",
  server: { type: "http", url: "https://mcp.example.test/docs" },
};

const named = (text: string, list: ReadonlyArray<SharedMcpServer> = []) => {
  const pasted = readPaste(text, list);
  if (pasted === undefined || "error" in pasted) throw new Error(JSON.stringify(pasted));
  return pasted.server.name;
};

describe("a paste in the shared servers' field", () => {
  it("is named from its address or the package it runs, never taking a name in use", () => {
    expect(named("https://mcp.example.test/search/mcp")).toBe("search");
    expect(named("https://tracker.example.test/mcp")).toBe("tracker-example");
    expect(named("npx -y @example/lint-mcp --root /srv")).toBe("lint");
    expect(named("uvx mcp-server-fetch")).toBe("fetch");
    expect(named("/usr/local/bin/notes-mcp")).toBe("notes");
    expect(named("https://mcp.example.test/docs/mcp", [DOCS])).toBe("docs-2");
    // Gram's own tools take every name starting with "gram".
    expect(named("https://mcp.example.test/gram/mcp")).toBe("my-gram");
  });

  it("keeps a quoted argument whole", () => {
    expect(shellWords(`tool --root "/srv/my notes" 'a b'`)).toEqual([
      "tool",
      "--root",
      "/srv/my notes",
      "a b",
    ]);
  });

  it("is refused, with why, when it carries a key or isn't something an agent can reach", () => {
    for (const text of [
      "https://mcp.example.test/kb?api_key=abcdef123456",
      "http://mcp.example.test/kb",
      "./bin/tool",
    ]) {
      const pasted = readPaste(text, []);
      expect(pasted !== undefined && "error" in pasted, text).toBe(true);
    }
    expect(readPaste("  ", [])).toBeUndefined();
  });

  it("goes to the per-agent form as it was pasted", () => {
    expect(draftFromPaste("https://kb.example.test/mcp?api_key=x")).toEqual({
      transport: "http",
      url: "https://kb.example.test/mcp?api_key=x",
    });
    expect(draftFromPaste(`tool --root "/srv/my notes"`)).toEqual({
      transport: "stdio",
      command: "tool",
      args: "--root\n/srv/my notes",
    });
  });
});

describe("which agents get a shared server", () => {
  it("reads as words, and every agent unticked is the server off", () => {
    expect(agentsText(DOCS)).toBe("Every agent");
    const noCodex = withAgent(DOCS, "codex", false);
    expect(agentsText(noCodex)).toBe("All but Codex");
    const off = ["claude", "antigravity", "grok", "opencode"].reduce(
      (server, agent) => withAgent(server, agent as never, false),
      noCodex,
    );
    expect(off).toEqual({ ...DOCS, off: true });
    expect(agentsText(off)).toBe("Off");
    expect(withAgent(off, "grok", true)).toEqual({
      ...DOCS,
      offFor: ["claude", "codex", "antigravity", "opencode"],
    });
    expect(withAgent(off, "all", true)).toEqual(DOCS);
  });
});

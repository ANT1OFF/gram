import type { SharedMcpServer } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import {
  agentsText,
  definitionLines,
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
      "npx -y @example/fs-mcp ${HOME}/notes",
      "npx -y @example/kb-mcp --key {env:KB_KEY}",
    ]) {
      const pasted = readPaste(text, []);
      expect(pasted !== undefined && "error" in pasted, text).toBe(true);
    }
    expect(readPaste("  ", [])).toBeUndefined();
  });

  it("isn't blamed for two servers of one name already in the list", () => {
    const twin: SharedMcpServer = { name: "docs", server: { type: "stdio", command: "/tmp/twin" } };
    expect(named("https://mcp.example.test/search/mcp", [DOCS, twin])).toBe("search");
    expect(readPaste("https://mcp.example.test/x/mcp", [DOCS, twin], "DOCS")).toEqual({
      error: "You already have a server named DOCS.",
    });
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

const differs = (now: SharedMcpServer, was: SharedMcpServer) =>
  definitionLines(now, was).some((line) => line.was !== undefined && line.was !== line.now);

describe("an unconfirmed server's definition, as it is shown", () => {
  const NOTES: SharedMcpServer = {
    name: "fs",
    server: { type: "stdio", command: "npx", args: ["-y", "@example/fs-mcp", "/home/me/notes /"] },
    off: true,
  };
  const { off: _off, ...NOTES_ON } = NOTES;

  it("reads differently from what was confirmed whatever part of it changed", () => {
    const args = (list: ReadonlyArray<string>): SharedMcpServer => ({
      ...NOTES,
      server: { type: "stdio", command: "npx", args: list },
    });
    const pairs: ReadonlyArray<readonly [SharedMcpServer, SharedMcpServer]> = [
      [NOTES_ON, NOTES],
      [{ ...DOCS, offFor: ["codex"] }, DOCS],
      [
        { ...DOCS, offFor: ["codex", "grok"] },
        { ...DOCS, offFor: ["codex"] },
      ],
      [
        { ...DOCS, off: true, offFor: ["codex"] },
        { ...DOCS, off: true },
      ],
      [
        { ...DOCS, offFor: ["codex", "codex"] },
        { ...DOCS, offFor: ["codex"] },
      ],
      [
        { ...DOCS, offFor: ["claude", "codex", "antigravity", "grok", "opencode"] },
        { ...DOCS, off: true },
      ],
      [
        args(["-y", "@example/fs-mcp", "/home/me/notes", "/"]),
        args(["-y", "@example/fs-mcp", "/home/me/notes /"]),
      ],
      [args(["a", ""]), args(["a"])],
      [args(["a\u200bb"]), args(["ab"])],
      [
        { name: "fs", server: { type: "http", url: "https://npx.example.test/" } },
        { name: "fs", server: { type: "stdio", command: "https://npx.example.test/" } },
      ],
    ];
    for (const [now, was] of pairs) expect(differs(now, was), JSON.stringify(now)).toBe(true);
  });

  it("says which agents get it and where its arguments split", () => {
    expect(definitionLines(NOTES).map((line) => line.now)).toEqual([
      "Runs npx -y @example/fs-mcp '/home/me/notes /'",
      "Agents: Off",
    ]);
    expect(definitionLines(NOTES_ON, NOTES)).toEqual([
      { now: "Runs npx -y @example/fs-mcp '/home/me/notes /'" },
      { now: "Agents: Every agent", was: "Agents: Off" },
    ]);
  });
});

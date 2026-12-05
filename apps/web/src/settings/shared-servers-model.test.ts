import type { SharedMcpServer } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import {
  agentsText,
  definitionLines,
  draftFromPaste,
  readPaste,
  rowNotes,
  shellWords,
  spell,
  spelledKey,
  whyNotConfirmable,
  withAgent,
  type Spelled,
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

const http = (url: string): SharedMcpServer => ({ name: "x", server: { type: "http", url } });

const shownPlainly = (pieces: Spelled) =>
  pieces.every((piece) => !("text" in piece) || /^[\x20-\x7e]*$/.test(piece.text));

const differs = (now: SharedMcpServer, was: SharedMcpServer) => {
  const lines = definitionLines(now, was);
  // Text is shown as it is, so it reads as its key only while nothing in it can pass for another.
  expect(lines.every((line) => shownPlainly(line.now) && shownPlainly(line.was ?? []))).toBe(true);
  return lines.some(
    (line) => line.was !== undefined && spelledKey(line.was) !== spelledKey(line.now),
  );
};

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
      // A look-alike letter: Cyrillic е in a host, х in the command.
      [args(["https://mcp.\u0435xample.com/sse"]), args(["https://mcp.example.com/sse"])],
      [
        { ...NOTES, server: { type: "stdio", command: "uv\u0445" } },
        { ...NOTES, server: { type: "stdio", command: "uvx" } },
      ],
      // Text that spells an escape, against the character it names.
      [args(["/srv/a\u00a0b"]), args(["/srv/a\\u{00a0}b"])],
      [args(["/srv/a\u00a0b"]), args(["/srv/aU+00A0b"])],
      // Both quoted, so only the mark's delimiting tells them apart.
      [args(["/srv/a b\u00a0"]), args(["/srv/a bU+00A0"])],
      [
        { name: "fs", server: { type: "http", url: "https://npx.example.test/" } },
        { name: "fs", server: { type: "stdio", command: "https://npx.example.test/" } },
      ],
      // Which values Gram gives it.
      [
        { ...NOTES, server: { type: "stdio", command: "npx", env: ["NPM_TOKEN"] } },
        { ...NOTES, server: { type: "stdio", command: "npx" } },
      ],
      [
        { ...NOTES, server: { type: "stdio", command: "npx", env: ["NPM_TOKEN", "A"] } },
        { ...NOTES, server: { type: "stdio", command: "npx", env: ["NPM_TOKEN"] } },
      ],
      [
        {
          ...DOCS,
          server: { type: "http", url: "https://mcp.example.test/docs", headers: ["x-api-key"] },
        },
        DOCS,
      ],
      [
        { ...DOCS, server: { type: "http", url: "https://mcp.example.test/docs", oauth: true } },
        DOCS,
      ],
    ];
    for (const [now, was] of pairs) expect(differs(now, was), JSON.stringify(now)).toBe(true);
  });

  it("names the values Gram gives a server, which a confirmation covers too", () => {
    const withToken: SharedMcpServer = {
      ...NOTES,
      server: { type: "stdio", command: "npx", env: ["NPM_TOKEN"] },
    };
    const said = definitionLines(withToken).map((line) => spelledKey(line.now));
    expect(said.some((line) => line.includes("NPM_TOKEN"))).toBe(true);
  });

  it("says which agents get it and where its arguments split", () => {
    expect(definitionLines(NOTES).map((line) => spelledKey(line.now))).toEqual([
      "Runs npx -y @example/fs-mcp '/home/me/notes /'",
      "Agents: Off",
    ]);
    expect(
      definitionLines(NOTES_ON, NOTES).map((line) => ({
        now: spelledKey(line.now),
        ...(line.was === undefined ? {} : { was: spelledKey(line.was) }),
      })),
    ).toEqual([
      { now: "Runs npx -y @example/fs-mcp '/home/me/notes /'" },
      { now: "Agents: Every agent", was: "Agents: Off" },
    ]);
  });

  it("marks every character outside plain ASCII by code point and script", () => {
    expect(spell("uv\u0445 a\u00a0b \\u{00a0}")).toEqual([
      { text: "uv" },
      { mark: "U+0445 Cyrillic" },
      { text: " a" },
      { mark: "U+00A0" },
      { text: "b \\u{00a0}" },
    ]);
  });

  it("can't be confirmed when the checks would refuse or rewrite it, and says why", () => {
    expect(whyNotConfirmable(DOCS)).toBeUndefined();
    for (const url of [
      "https://MCP.example.test/docs",
      "https://mcp.\u0435xample.test/docs",
      "https://mcp.example.test/\u202epm.lmth/mcp",
    ])
      expect(whyNotConfirmable(http(url)), url).toBeDefined();
    expect(whyNotConfirmable({ ...DOCS, offFor: ["codex", "codex"] })).toBeDefined();
    expect(
      whyNotConfirmable({ ...DOCS, server: { type: "stdio", command: "./bin/tool" } }),
    ).toMatch(/./);
  });
});

const own = (target: "claude" | "antigravity") => ({
  target,
  signIn: "reported" as const,
  servers: [{ name: "docs", transport: "http" as const, scope: "user", carriesValues: false }],
});

describe("what a shared server's row says of the agents' own servers", () => {
  it("names only an agent whose threads load its own server of that name", () => {
    // Gram's Antigravity threads take the shared server whatever agy's own config holds.
    expect(rowNotes(DOCS, [own("antigravity")])).toEqual([]);
    expect(rowNotes(DOCS, [own("claude"), own("antigravity")])).toEqual([
      "Claude Code uses its own",
    ]);
  });
});

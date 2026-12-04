import { describe, expect, it } from "vitest";
import {
  saveSharedServer,
  sharedServersForSession,
  type SaveSharedMcpServerPayload,
  type SharedMcpServer,
} from "./shared-mcp.ts";

const made = { id: "new-id", now: 1000, reserved: ["gram"] };
const DOCS: SharedMcpServer = {
  id: "docs-id",
  name: "docs",
  server: { type: "http", url: "https://mcp.example.test/docs" },
  addedAt: 1,
};

const errorsOf = (payload: SaveSharedMcpServerPayload, list = [DOCS]) => {
  const result = saveSharedServer(list, payload, made);
  if (result.ok) throw new Error("expected it to be refused");
  return result.errors.join(" ");
};

describe("saving a shared MCP server", () => {
  it("adds a new one and keeps an edited one's id and when it was added", () => {
    const added = saveSharedServer(
      [DOCS],
      { name: "lint", server: { type: "stdio", command: "lint-mcp", args: [] } },
      made,
    );
    expect(added).toEqual({
      ok: true,
      servers: [
        DOCS,
        {
          id: "new-id",
          name: "lint",
          server: { type: "stdio", command: "lint-mcp" },
          addedAt: 1000,
        },
      ],
    });
    const edited = saveSharedServer(
      [DOCS],
      { id: "docs-id", name: "docs", server: DOCS.server, offFor: ["codex", "codex"] },
      made,
    );
    expect(edited).toEqual({ ok: true, servers: [{ ...DOCS, offFor: ["codex"] }] });
  });

  it("refuses a name it already has, in any case, and Gram's own", () => {
    expect(errorsOf({ name: "DOCS", server: DOCS.server })).toContain("already have");
    expect(errorsOf({ name: "Gram", server: DOCS.server })).toContain("Gram's own");
    expect(errorsOf({ name: "a b", server: DOCS.server })).toContain("letters, digits");
    expect(errorsOf({ id: "gone", name: "x", server: DOCS.server })).toContain("no longer");
  });

  it("refuses a credential in the address or the command, and plain http off this machine", () => {
    for (const url of [
      "https://user:pass@mcp.example.test/docs",
      "https://mcp.example.test/docs?api_key=abc",
      "http://mcp.example.test/docs",
      "ftp://mcp.example.test/docs",
    ])
      expect(errorsOf({ name: "x", server: { type: "http", url } }), url).not.toBe("");
    expect(
      errorsOf({
        name: "x",
        server: { type: "stdio", command: "tool", args: ["--token", "abc"] },
      }),
    ).toContain("credential");
    expect(errorsOf({ name: "x", server: { type: "stdio", command: "./bin/tool" } })).toContain(
      "relative path",
    );
  });
});

describe("the shared servers a session is given", () => {
  const LINT: SharedMcpServer = {
    id: "lint-id",
    name: "lint",
    server: { type: "stdio", command: "lint-mcp", args: ["--stdio"] },
    addedAt: 2,
  };

  it("leaves out one that is off, or off for the session's agent", () => {
    const list = [
      { ...DOCS, offFor: ["antigravity" as const] },
      { ...LINT, off: true },
      { ...DOCS, id: "kb", name: "kb" },
    ];
    expect(sharedServersForSession(list, "antigravity", { local: true })).toEqual([
      { type: "http", name: "kb", url: "https://mcp.example.test/docs" },
    ]);
    expect(sharedServersForSession(list, "grok", { local: true }).map((s) => s.name)).toEqual([
      "docs",
      "kb",
    ]);
  });

  it("runs a program only for a session on this machine", () => {
    expect(sharedServersForSession([DOCS, LINT], "grok", { local: true })).toEqual([
      { type: "http", name: "docs", url: "https://mcp.example.test/docs" },
      { type: "stdio", name: "lint", command: "lint-mcp", args: ["--stdio"] },
    ]);
    expect(sharedServersForSession([DOCS, LINT], "grok", { local: false })).toEqual([
      { type: "http", name: "docs", url: "https://mcp.example.test/docs" },
    ]);
  });
});

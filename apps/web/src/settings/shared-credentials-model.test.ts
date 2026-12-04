import type { SharedMcpServer, SharedMcpServerEntry } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import {
  credentialView,
  notGivenText,
  withSignIn,
  withValueName,
} from "./shared-credentials-model";

const SEARCH: SharedMcpServer = {
  name: "search",
  server: { type: "http", url: "https://mcp.example.invalid/search", headers: ["X-Api-Key"] },
};
const TRACKER: SharedMcpServer = {
  name: "tracker",
  server: { type: "http", url: "https://mcp.example.invalid/tracker", oauth: true },
};
const LINT: SharedMcpServer = {
  name: "lint",
  server: { type: "stdio", command: "npx", args: ["-y", "@example/lint-mcp"] },
};

const entry = (
  server: SharedMcpServer,
  rest: Partial<SharedMcpServerEntry> = {},
): SharedMcpServerEntry => ({ server, status: "confirmed", ...rest });

describe("a shared server's key or sign-in, as its row shows it", () => {
  it("offers the step that gets an agent the server, and none once it has it", () => {
    const missing = entry(SEARCH, {
      health: "needs-key",
      values: [{ name: "x-api-key", set: false }],
    });
    expect(credentialView(missing)?.step).toEqual({
      kind: "value",
      name: "X-Api-Key",
      label: "Add key",
    });
    expect(
      credentialView(
        entry(SEARCH, { health: "refused", values: [{ name: "x-api-key", set: true }] }),
      )?.step,
    ).toMatchObject({ kind: "value", label: "Replace key" });
    expect(credentialView(entry(TRACKER, { health: "needs-sign-in" }))?.step).toMatchObject({
      kind: "sign-in",
    });
    expect(
      credentialView(entry(TRACKER, { health: "working", signsInAt: "auth.example.invalid" })),
    ).toMatchObject({ tone: "ok", at: "auth.example.invalid" });
    expect(credentialView(entry(TRACKER, { health: "working" }))?.step).toBeUndefined();
    expect(credentialView(entry(LINT))).toBeUndefined();
  });

  it("says when the key store can't be read rather than that a key is missing", () => {
    const unread = credentialView(
      entry(SEARCH, {
        valuesUnread: true,
        health: "needs-key",
        values: [{ name: "x-api-key", set: false }],
      }),
    );
    expect(unread?.tone).toBe("bad");
    expect(unread?.step).toBeUndefined();
  });

  it("names every agent and folder a server isn't given to", () => {
    expect(notGivenText(entry(LINT))).toBeUndefined();
    const left = notGivenText(
      entry(LINT, { valuesNotFor: ["opencode", "folder-not-trusted", "older-claude"] }),
    );
    expect(left).toContain("OpenCode");
    expect(left).toContain("Claude Code before 2.1.330");
    expect(left).toContain("trust");
  });
});

describe("changing what a shared server takes", () => {
  it("adds a header to a remote server, a variable to a program, and keeps the rest", () => {
    expect(withValueName(SEARCH, " Authorization ").server).toEqual({
      ...SEARCH.server,
      headers: ["X-Api-Key", "Authorization"],
    });
    expect(withValueName(LINT, "LINT_TOKEN").server).toEqual({
      ...LINT.server,
      env: ["LINT_TOKEN"],
    });
    expect(withSignIn(SEARCH).server).toEqual({ ...SEARCH.server, oauth: true });
    expect(withSignIn(LINT)).toBe(LINT);
  });
});

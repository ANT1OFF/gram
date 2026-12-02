import { describe, expect, it } from "@effect/vitest";
import { GramRpcs } from "@gram/contracts";

import { COMPANION_RPCS, companionMay } from "./companion-guard.ts";

const approval = (scope: string) => ({ kind: "approval", decision: "allow", scope });

describe("the companion's reach", () => {
  it("names only RPCs that exist, and refuses every other one", () => {
    const known = new Set(GramRpcs.requests.keys());
    expect([...COMPANION_RPCS].filter((tag) => !known.has(tag))).toEqual([]);
    const open = [...known].filter((tag) => companionMay(tag, {}));
    expect(open.every((tag) => COMPANION_RPCS.has(tag))).toBe(true);
    for (const tag of [
      "settings.set",
      "connectors.list",
      "git.push",
      "terminal.open",
      "memory.write",
      "thread.create",
      "thread.setMode",
      "workspace.save",
      "workspace.remove",
      "orchestrator.setCharter",
    ])
      expect(companionMay(tag, {})).toBe(false);
  });

  it("sends only what the person typed, without a grant, a sender or an interrupt", () => {
    const base = { threadId: "t", clientMessageId: "m" };
    expect(companionMay("thread.send", { ...base, input: { text: "hi", attachments: [] } })).toBe(
      true,
    );
    for (const extra of [
      { author: "server" },
      { origin: {} },
      { notice: {} },
      { conversation: {} },
    ])
      expect(companionMay("thread.send", { ...base, input: { text: "hi", ...extra } })).toBe(false);
    expect(companionMay("thread.send", { ...base, input: { text: "hi" }, deviceGrant: {} })).toBe(
      false,
    );
    expect(companionMay("thread.steer", { ...base, input: { text: "hi" }, interrupt: true })).toBe(
      false,
    );
  });

  it("approves once, never for every later session", () => {
    expect(companionMay("thread.respond", { answer: approval("once") })).toBe(true);
    expect(companionMay("thread.respond", { answer: approval("session") })).toBe(false);
    expect(companionMay("thread.respond", { answer: approval("always") })).toBe(false);
    expect(companionMay("thread.respond", { answer: { kind: "question", answers: {} } })).toBe(
      true,
    );
    expect(
      companionMay("thread.respondMany", {
        answers: [{ answer: approval("once") }, { answer: approval("always") }],
      }),
    ).toBe(false);
  });

  it("opens a workspace's orchestrator by its workspace only", () => {
    expect(companionMay("orchestrator.open", { workspaceId: "w" })).toBe(true);
    expect(companionMay("orchestrator.open", { projectId: "p" })).toBe(false);
    expect(companionMay("orchestrator.open", { workspaceId: "w", projectId: "p" })).toBe(false);
  });
});

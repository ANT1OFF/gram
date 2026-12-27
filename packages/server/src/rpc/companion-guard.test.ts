import { describe, expect, it } from "@effect/vitest";
import { GramRpcs, QUESTIONS_FILE } from "@gram/contracts";

import { join } from "node:path";

import {
  attachedPaths,
  COMPANION_RPCS,
  companionMay,
  inThreadAttachments,
  threadsNamed,
} from "./companion-guard.ts";

const approval = (scope: string) => ({ kind: "approval", decision: "allow", scope });

const plan = (answer: Record<string, unknown>) =>
  companionMay("thread.respond", { answer: { kind: "plan", ...answer } });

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
    for (const action of ["thread.send", "thread.steer"])
      for (const key of ["deviceGrant", "deviceNone"])
        expect(companionMay(action, { ...base, input: { text: "hi" }, [key]: {} })).toBe(false);
    const answer = { workspaceId: "w1", question: "Keep both?", answer: "yes" };
    expect(companionMay("question.answer", answer)).toBe(true);
    for (const key of ["deviceGrant", "deviceNone"])
      expect(companionMay("question.answer", { ...answer, [key]: {} })).toBe(false);
    for (const action of ["thread.deviceWanted", "thread.deviceAnswer"])
      expect(companionMay(action, base)).toBe(false);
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

  it("never approves a plan or interrupts a turn, so it can't change how a thread runs", () => {
    expect(plan({ decision: "approve" })).toBe(false);
    expect(plan({ decision: "approve", mode: "bypassPermissions" })).toBe(false);
    expect(plan({ decision: "reject", mode: "acceptEdits" })).toBe(false);
    expect(plan({ decision: "reject" })).toBe(true);
    expect(
      companionMay("thread.respondMany", {
        answers: [{ answer: { kind: "plan", decision: "approve" } }],
      }),
    ).toBe(false);
    expect(companionMay("thread.restartSession", { threadId: "t", midTurn: "interrupt" })).toBe(
      false,
    );
    expect(companionMay("thread.restartSession", { threadId: "t", midTurn: "afterTurn" })).toBe(
      true,
    );
  });

  it("reads only the open questions of a workspace's memory, and images of a thread", () => {
    expect(companionMay("memory.read", { workspaceId: "w", path: QUESTIONS_FILE })).toBe(true);
    expect(companionMay("memory.read", { workspaceId: "w", path: "goals.md" })).toBe(false);
    expect(companionMay("fs.image", { path: "/a.png" })).toBe(false);
    expect(companionMay("attachment.upload", { draftId: "d", name: "a", data: "" })).toBe(false);
  });

  it("names every thread a call acts on, and the files a message attaches", () => {
    expect(threadsNamed("thread.send", { threadId: "t" })).toEqual(["t"]);
    expect(threadsNamed("attachment.read", { threadId: "t", path: "/p" })).toEqual(["t"]);
    expect(
      threadsNamed("thread.respondMany", { answers: [{ threadId: "a" }, { threadId: "b" }] }),
    ).toEqual(["a", "b"]);
    expect(threadsNamed("workspace.list", undefined)).toEqual([]);
    expect(
      attachedPaths("thread.send", { input: { text: "", attachments: [{ path: "/x" }, {}] } }),
    ).toEqual(["/x", ""]);
  });

  it("attaches only files in the thread's own attachment folder", () => {
    const data = "/data";
    const own = join(data, "attachments", "t1");
    expect(inThreadAttachments(data, "t1", join(own, "a.png"))).toBe(true);
    for (const path of [
      own,
      join(data, "attachments", "t2", "a.png"),
      `${own}/../t2/a.png`,
      "/etc/passwd",
      "a.png",
      "",
    ])
      expect(inThreadAttachments(data, "t1", path)).toBe(false);
  });

  it("starts a thread only in the current checkout, in the default mode, with what was typed", () => {
    const create = {
      projectRoot: "/p",
      checkout: { kind: "current" },
      mode: "default",
      title: "Focus",
      input: { text: "hi" },
    };
    expect(companionMay("thread.create", create)).toBe(true);
    for (const refused of [
      { ...create, mode: "bypassPermissions" },
      { ...create, mode: undefined },
      { ...create, checkout: { kind: "newWorktree", branch: "b" } },
      { ...create, checkout: { kind: "current", hostId: "m" } },
      { ...create, alsoIn: ["/etc"] },
      { ...create, resumeSessionId: "s" },
      { ...create, model: { agent: "claude", model: "opus" } },
      { ...create, input: { text: "hi", attachments: [{ path: "/a.png" }] } },
      { ...create, input: { text: "hi", author: "server" } },
    ])
      expect(companionMay("thread.create", refused)).toBe(false);
  });

  it("sends what the person was in on screen, and scopes stopping the private screen by thread", () => {
    expect(
      companionMay("thread.send", {
        threadId: "t",
        clientMessageId: "m",
        input: { text: "hi", screen: { app: "Editor" } },
      }),
    ).toBe(true);
    expect(threadsNamed("computerView.stop", { threadId: "t" })).toEqual(["t"]);
    expect(threadsNamed("computerView.subscribe", { frames: false })).toEqual([]);
  });
});

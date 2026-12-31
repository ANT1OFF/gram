import type { AgentFailure, ProfileId, ThreadId } from "@gram/contracts";
import { describe, expect, it } from "vitest";
import { BACKUP_MIN_WAIT_MS, backupOf, heldAtCap, isOutage } from "./backup-model.ts";

const failure = (over: Partial<AgentFailure>): AgentFailure => ({
  kind: "unknown",
  retryable: false,
  ...over,
});
const down = failure({ kind: "network", retryable: true });
const claude = {
  model: { agent: "claude" as const, model: "opus" },
  parked: false,
  profile: {
    charter: "",
    fallbacks: [
      { agent: "claude" as const, model: "sonnet" },
      { agent: "codex" as const, model: "gpt", effort: "high" as const },
    ],
  },
};
const NOW = 1_000_000;
const limit = (inMs: number) => ({ kind: "limit" as const, attempt: 0, resumeAt: NOW + inMs });

describe("the backup of a thread whose provider stopped", () => {
  it("keeps a gateway thread on its route", () => {
    const gateway = {
      ...claude,
      model: { ...claude.model, profileId: "gateway" as ProfileId },
    };
    expect(backupOf(gateway, down, limit(3600000), NOW)).toBeUndefined();
    expect(backupOf(gateway, down, undefined, NOW)).toBeUndefined();
  });
  it("tells a provider that is down from one that declined the work", () => {
    expect(isOutage(down)).toBe(true);
    expect(isOutage(failure({ kind: "rateLimit", httpStatus: 529, retryable: true }))).toBe(true);
    expect(isOutage(failure({ httpStatus: 500, retryable: true }))).toBe(true);
    expect(isOutage(failure({ code: "internalServerError", retryable: true }))).toBe(true);
    // An agent that crashed says nothing of its provider.
    expect(isOutage(failure({ retryable: true }))).toBe(false);
    // A safety refusal, a spend cap, a lost sign-in and a retired model are a person's to settle.
    expect(isOutage(failure({ code: "cyberPolicy" }))).toBe(false);
    expect(isOutage(failure({ kind: "costGuard", httpStatus: 402 }))).toBe(false);
    expect(isOutage(failure({ kind: "auth", httpStatus: 401 }))).toBe(false);
    expect(isOutage(failure({ kind: "modelUnavailable", httpStatus: 404 }))).toBe(false);
  });

  it("knows a run held at its own spend cap from a provider that is busy", () => {
    expect(
      heldAtCap("429 This run's calls in flight could take it to its spend cap ($5.00)."),
    ).toBe(true);
    expect(heldAtCap("429 Too many requests. Try again later.")).toBe(false);
  });

  it("takes the next fallback in an outage, and another agent's at a usage limit", () => {
    expect(backupOf(claude, down, undefined, NOW)).toEqual({
      agent: "claude",
      model: "sonnet",
      why: "outage",
    });
    const spent = failure({ kind: "rateLimit" });
    expect(backupOf(claude, spent, limit(BACKUP_MIN_WAIT_MS + 1), NOW)).toEqual({
      agent: "codex",
      model: "gpt",
      effort: "high",
      why: "limit",
    });
    expect(backupOf(claude, spent, limit(BACKUP_MIN_WAIT_MS), NOW)).toBeUndefined();
  });

  it("waits out a few refusals before it moves", () => {
    const retry = (attempt: number) => ({ kind: "backoff" as const, attempt, resumeAt: NOW });
    const refused = failure({ kind: "rateLimit", httpStatus: 429, retryable: true });
    expect(backupOf(claude, refused, retry(2), NOW)).toBeUndefined();
    expect(backupOf(claude, refused, retry(3), NOW)?.model).toBe("sonnet");
  });

  it("never goes back, and moves no thread that can't start fresh", () => {
    const moved = { ...claude, model: { agent: "codex" as const, model: "gpt" } };
    expect(backupOf(moved, down, undefined, NOW)).toBeUndefined();
    expect(backupOf({ ...claude, profile: { charter: "" } }, down, undefined, NOW)).toBeUndefined();
    expect(backupOf({ ...claude, role: "orchestrator" }, down, undefined, NOW)).toBeUndefined();
    expect(backupOf({ ...claude, parked: true }, down, undefined, NOW)).toBeUndefined();
    const fork = { ...claude, forkedFrom: { threadId: "t" as ThreadId, agentSessionId: "s" } };
    expect(backupOf(fork as never, down, undefined, NOW)).toBeUndefined();
  });
});

import { meterButtonLabel, meterLabel, meterText } from "@/usage/limit-format";
import type { AgentKind, LimitRecord, ServerEvent, ThreadId } from "@gram/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  currentLimit,
  missingReading,
  ADVISORY_POOLS,
  meterSection,
  limitsOf,
  limitStale,
  LIMIT_STALE_MS,
  limitSpent,
  limitTone,
  limitWarns,
  nextLimitChange,
  limitWindowOf,
  nextExpiry,
  NO_RESET_TTL_MS,
  shownLimit,
  tightestLimit,
  useUsageLimits,
  withReading,
  type UsageLimit,
  type UsageLimits,
} from "./usage-limits";

type Reading = Extract<ServerEvent, { type: "usageLimit" }>;

const UNKNOWN_AGENT = "unknown-agent" as string as AgentKind;

const NOW = Date.parse("2026-10-15T12:00:00Z");
const HOUR = 3_600_000;

const reading = (overrides: Partial<Reading> = {}): Reading => ({
  type: "usageLimit",
  threadId: "t-1" as ThreadId,
  agent: "claude",
  status: "allowed",
  window: "five_hour",
  utilization: 0.42,
  resetsAt: NOW + 2 * HOUR,
  ...overrides,
});

beforeEach(() => vi.useFakeTimers({ now: NOW }));

/** A current reading at `utilization`. */
const limitAt = (utilization: number, status: UsageLimit["status"]): UsageLimit => ({
  utilization,
  status,
  expiresAt: NOW + HOUR,
});

afterEach(() => {
  vi.useRealTimers();
  useUsageLimits.setState({ limits: {} });
});

describe("usage limit readings", () => {
  it("takes scoped account readings only through the server's selected snapshot", () => {
    const limits = limitsOf(
      [{ ...reading(), at: NOW, samples: [], utilization: 0.24, accountScope: "current-login" }],
      NOW,
    );
    expect(
      withReading(
        limits,
        reading({ status: "rejected", utilization: 1, accountScope: "old-or-remote-login" }),
        NOW + 1000,
      ),
    ).toBe(limits);
    expect(limits.claude?.fiveHour?.utilization).toBe(0.24);
  });
  it("names the 5-hour and weekly windows, and no others", () => {
    expect(limitWindowOf("five_hour")).toBe("fiveHour");
    expect(limitWindowOf("seven_day")).toBe("weekly");
    expect(limitWindowOf("seven_day_opus")).toBeUndefined();
    expect(limitWindowOf("overage")).toBeUndefined();
    expect(limitWindowOf("usage")).toBeUndefined();
  });

  it("keeps Copilot's chat and premium quotas apart, and only chat sets the meter", () => {
    const monthly = {
      agent: "copilot" as const,
      window: "monthly",
      resetsAt: NOW + 20 * 24 * HOUR,
    };
    let limits = withReading(
      {},
      reading({ ...monthly, quota: "chat", status: "allowed", utilization: 0.3 }),
      NOW,
    );
    limits = withReading(
      limits,
      reading({
        ...monthly,
        quota: "premium_interactions",
        scope: "models",
        status: "rejected",
        utilization: 1,
      }),
      NOW,
    );
    expect(limits.copilot?.monthly?.utilization).toBe(0.3);
    expect(limits.copilot?.premium?.status).toBe("rejected");
    expect(tightestLimit(limits, NOW)).toMatchObject({ provider: "copilot", window: "monthly" });
  });

  it("tracks Antigravity Gemini pool 5-hour and weekly windows and shows them on Antigravity threads", () => {
    let limits = withReading(
      {},
      reading({
        agent: "antigravity",
        window: "five_hour",
        quota: "gemini",
        scope: "models",
        utilization: 0.35,
      }),
      NOW,
    );
    limits = withReading(
      limits,
      reading({
        agent: "antigravity",
        window: "seven_day",
        quota: "gemini",
        scope: "models",
        utilization: 0.12,
        resetsAt: NOW + 72 * HOUR,
      }),
      NOW,
    );
    limits = withReading(limits, reading({ agent: "claude", utilization: 0.6 }), NOW);
    expect(limits.antigravity?.fiveHour?.utilization).toBe(0.35);
    expect(limits.antigravity?.weekly?.utilization).toBe(0.12);
    expect(shownLimit(limits, NOW, "antigravity")).toMatchObject({
      provider: "antigravity",
      window: "fiveHour",
      why: "agent",
    });
  });

  it("keeps the latest reading per provider and window", () => {
    const { record } = useUsageLimits.getState();
    record(reading());
    record(reading({ window: "seven_day", utilization: 0.61, resetsAt: NOW + 72 * HOUR }));
    record(reading({ agent: "codex", utilization: 0.85, status: "warning" }));
    vi.advanceTimersByTime(60_000);
    record(reading({ utilization: 0.5 }));
    expect(useUsageLimits.getState().limits).toEqual({
      claude: {
        fiveHour: {
          utilization: 0.5,
          status: "allowed",
          resetsAt: NOW + 2 * HOUR,
          expiresAt: NOW + 2 * HOUR,
          at: NOW + 60_000,
          samples: [
            { at: NOW, utilization: 0.42 },
            { at: NOW + 60_000, utilization: 0.5 },
          ],
        },
        weekly: {
          utilization: 0.61,
          status: "allowed",
          resetsAt: NOW + 72 * HOUR,
          expiresAt: NOW + 72 * HOUR,
          at: NOW,
          samples: [{ at: NOW, utilization: 0.61 }],
        },
      },
      codex: {
        fiveHour: {
          utilization: 0.85,
          status: "warning",
          resetsAt: NOW + 2 * HOUR,
          expiresAt: NOW + 2 * HOUR,
          at: NOW,
          samples: [{ at: NOW, utilization: 0.85 }],
        },
      },
    });
  });

  it("ignores gateways, other agents, other windows, and a share it can't place", () => {
    const empty: UsageLimits = {};
    expect(withReading(empty, reading({ gateway: true }), NOW)).toBe(empty);
    expect(withReading(empty, reading({ agent: UNKNOWN_AGENT }), NOW)).toBe(empty);
    expect(withReading(empty, reading({ window: "overage" }), NOW)).toBe(empty);
    const { utilization: _none, ...unmeasured } = reading({ status: "warning" });
    expect(withReading(empty, unmeasured, NOW)).toBe(empty);
  });

  it("reads a rejection without a share as the whole window, and clamps the rest", () => {
    const { utilization: _none, ...rejected } = reading({ status: "rejected" });
    expect(withReading({}, rejected, NOW).claude?.fiveHour?.utilization).toBe(1);
    expect(withReading({}, reading({ utilization: 1.4 }), NOW).claude?.fiveHour?.utilization).toBe(
      1,
    );
    expect(withReading({}, reading({ utilization: -1 }), NOW).claude?.fiveHour?.utilization).toBe(
      0,
    );
  });

  it("ignores a reading that arrives with its reset already passed, or passing now", () => {
    const current = withReading({}, reading({ utilization: 0.3 }), NOW);
    expect(withReading(current, reading({ utilization: 0.9, resetsAt: NOW - 1 }), NOW)).toBe(
      current,
    );
    expect(withReading(current, reading({ utilization: 0.9, resetsAt: NOW }), NOW)).toBe(current);
    expect(withReading({}, reading({ resetsAt: NOW - HOUR }), NOW)).toEqual({});
  });

  it("lets a rejection with no reset lapse, or clears it at the next reading", () => {
    const { resetsAt: _none, utilization: _share, ...rejected } = reading({ status: "rejected" });
    const pinned = withReading({}, rejected, NOW);
    expect(tightestLimit(pinned, NOW)?.limit.utilization).toBe(1);
    expect(tightestLimit(pinned, NOW + NO_RESET_TTL_MS - 1)?.limit.status).toBe("rejected");
    expect(tightestLimit(pinned, NOW + NO_RESET_TTL_MS)).toBeUndefined();
    expect(nextExpiry(pinned, NOW)).toBe(NOW + NO_RESET_TTL_MS);
    const cleared = withReading(pinned, reading({ utilization: 0.2 }), NOW + 60_000);
    expect(tightestLimit(cleared, NOW + 60_000)?.limit).toMatchObject({
      utilization: 0.2,
      status: "allowed",
    });
  });

  it("moves a reset-less reading's expiry on when it is read again", () => {
    const { resetsAt: _none, ...noReset } = reading({ window: "seven_day", utilization: 0.3 });
    const first = withReading({}, noReset, NOW);
    const again = withReading(first, noReset, NOW + HOUR / 2);
    expect(again).not.toBe(first);
    expect(again.claude?.weekly?.expiresAt).toBe(NOW + HOUR / 2 + NO_RESET_TTL_MS);
  });

  it("leaves the state alone when a reading repeats", () => {
    const { record } = useUsageLimits.getState();
    record(reading());
    const before = useUsageLimits.getState();
    record(reading({ threadId: "t-2" as ThreadId }));
    expect(useUsageLimits.getState()).toBe(before);
  });
});

describe("the tightest limit", () => {
  const limits = [
    reading(),
    reading({ window: "seven_day", utilization: 0.61, resetsAt: NOW + 72 * HOUR }),
    reading({ agent: "codex", utilization: 0.12, resetsAt: NOW + HOUR }),
    reading({ agent: "codex", window: "seven_day", utilization: 0.3, resetsAt: NOW + 120 * HOUR }),
  ].reduce<UsageLimits>((all, r) => withReading(all, r, NOW), {});

  it("is the one closest to its limit", () => {
    expect(tightestLimit(limits, NOW)).toMatchObject({
      provider: "claude",
      window: "weekly",
      limit: { utilization: 0.61 },
    });
  });

  it("on a thread, is that thread's agent's, unless another provider's is about to stop work", () => {
    // A Codex thread shows Codex's tightest window, not Claude's higher one.
    expect(shownLimit(limits, NOW, "codex")).toMatchObject({
      provider: "codex",
      window: "weekly",
      why: "agent",
    });
    expect(shownLimit(limits, NOW, "claude")).toMatchObject({ provider: "claude", why: "agent" });
    // Off a thread, or for an agent the meter has no reading for, the highest of all.
    expect(shownLimit(limits, NOW, undefined)).toMatchObject({
      provider: "claude",
      why: "highest",
    });
    expect(shownLimit(limits, NOW, "opencode")).toMatchObject({
      provider: "claude",
      why: "highest",
    });
    // Claude at 95% warns: a Codex thread shows it, as it would stop Claude's work anywhere.
    const warning = withReading(limits, reading({ utilization: 0.95 }), NOW + 60_000);
    expect(shownLimit(warning, NOW + 60_000, "codex")).toMatchObject({
      provider: "claude",
      why: "highest",
    });
    expect(shownLimit({}, NOW, "claude")).toBeUndefined();
  });

  it("drops a reading once its window has reset, at the reset itself too", () => {
    const later = NOW + 73 * HOUR;
    expect(currentLimit(limits.claude?.weekly, NOW + 72 * HOUR - 1)).toBeDefined();
    expect(currentLimit(limits.claude?.weekly, NOW + 72 * HOUR)).toBeUndefined();
    expect(currentLimit(limits.claude?.weekly, later)).toBeUndefined();
    expect(tightestLimit(limits, later)).toMatchObject({ provider: "codex", window: "weekly" });
    expect(tightestLimit({}, NOW)).toBeUndefined();
  });

  it("on a tie, is the one that resets first", () => {
    const tied = [
      reading({ utilization: 0.5, resetsAt: NOW + 3 * HOUR }),
      reading({ agent: "codex", utilization: 0.5, resetsAt: NOW + HOUR }),
    ].reduce<UsageLimits>((all, r) => withReading(all, r, NOW), {});
    expect(tightestLimit(tied, NOW)?.provider).toBe("codex");
  });

  it("knows when the meter has to look again", () => {
    expect(nextExpiry(limits, NOW)).toBe(NOW + HOUR);
    expect(nextExpiry(limits, NOW + HOUR)).toBe(NOW + 2 * HOUR);
    expect(nextExpiry({}, NOW)).toBeUndefined();
  });

  it("warns from 90% and at a rejection", () => {
    expect(limitWarns(limitAt(0.85, "allowed"))).toBe(false);
    expect(limitWarns(limitAt(0.89, "allowed"))).toBe(false);
    expect(limitWarns(limitAt(0.9, "allowed"))).toBe(true);
    expect(limitWarns(limitAt(0.4, "rejected"))).toBe(true);
  });

  it("is neutral below 90%, amber from there, and red once spent with no credits", () => {
    expect(limitTone(limitAt(0.85, "allowed"))).toBe("neutral");
    expect(limitTone(limitAt(0.92, "allowed"))).toBe("warning");
    expect(limitTone(limitAt(1, "allowed"))).toBe("spent");
    expect(limitTone(limitAt(0.4, "rejected"))).toBe("spent");
    // On credits a full window is no stop: it stays a warning.
    const onCredits = { ...limitAt(1, "allowed"), credits: true as const };
    expect(limitSpent(onCredits)).toBe(false);
    expect(limitTone(onCredits)).toBe("warning");
  });
});

/** A reading as the server kept it, read 40 minutes ago. */
const kept = (overrides: Partial<LimitRecord> = {}): LimitRecord => ({
  agent: "claude",
  window: "five_hour",
  status: "allowed",
  utilization: 0.42,
  resetsAt: NOW + 2 * HOUR,
  at: NOW - 40 * 60_000,
  samples: [{ at: NOW - 40 * 60_000, utilization: 0.42 }],
  ...overrides,
});

describe("the server's kept readings", () => {
  it("replace what the client had, keeping only the subscription's current windows", () => {
    useUsageLimits.getState().record(reading({ agent: "codex", utilization: 0.9 }));
    useUsageLimits
      .getState()
      .replace([
        kept(),
        kept({ profileId: "gateway" }),
        kept({ window: "overage" }),
        kept({ window: "seven_day", resetsAt: NOW - 1 }),
        kept({ agent: UNKNOWN_AGENT }),
      ]);
    const { limits } = useUsageLimits.getState();
    expect(limits).toEqual({
      claude: {
        fiveHour: {
          utilization: 0.42,
          status: "allowed",
          resetsAt: NOW + 2 * HOUR,
          expiresAt: NOW + 2 * HOUR,
          at: NOW - 40 * 60_000,
          samples: [{ at: NOW - 40 * 60_000, utilization: 0.42 }],
        },
      },
    });
  });

  it("show their age once no agent has repeated them for a while", () => {
    const limits = limitsOf([kept({ at: NOW - LIMIT_STALE_MS + 1 })], NOW);
    const limit = limits.claude!.fiveHour!;
    expect(limitStale(limit, NOW)).toBe(false);
    expect(nextLimitChange(limits, NOW)).toBe(NOW + 1);
    expect(limitStale(limit, NOW + 1)).toBe(true);
    // A fresh report makes it current again and adds to the same window's samples.
    const after = withReading(limits, reading({ utilization: 0.45 }), NOW + 1);
    expect(limitStale(after.claude!.fiveHour!, NOW + 1)).toBe(false);
    expect(after.claude!.fiveHour!.samples).toHaveLength(2);
  });
});

describe("missingReading", () => {
  const limit = { utilization: 0.4, status: "allowed" as const, resetsAt: 1_000, expiresAt: 1_000 };
  it("tells a window that reset from one never reported and one that lapsed", () => {
    expect(missingReading(limit, 999)).toBeUndefined();
    expect(missingReading(limit, 1_000)).toBe("reset");
    expect(missingReading(undefined, 1_000)).toBe("unreported");
    const { resetsAt: _none, ...noReset } = limit;
    expect(missingReading(noReset, 1_000)).toBe("lapsed");
  });
});

it("isolates advisory pools on snapshots and live events", () => {
  const events = [
    reading({ agent: "claude", window: "seven_day", utilization: 0.12 }),
    reading({
      agent: "claude",
      window: "seven_day",
      quota: "opus",
      scope: "models",
      utilization: 1,
      status: "rejected",
    }),
    reading({
      agent: "claude",
      window: "seven_day",
      quota: "sonnet",
      scope: "models",
      utilization: 0.65,
    }),
    reading({
      agent: "antigravity",
      quota: "gemini",
      scope: "models",
      utilization: 1,
      status: "rejected",
    }),
    reading({ agent: "antigravity", quota: "3p", scope: "models", utilization: 0.1 }),
  ];
  const snapshot = limitsOf(
    events.map((event) => ({ ...event, utilization: event.utilization!, at: NOW, samples: [] })),
    NOW,
  );
  const live = events.reduce<UsageLimits>((limits, event) => withReading(limits, event, NOW), {});
  for (const limits of [snapshot, live]) {
    expect(limits.claude?.weekly?.utilization).toBe(0.12);
    expect(limits.claude?.pools?.opus?.weekly?.utilization).toBe(1);
    expect(limits.claude?.pools?.sonnet?.weekly?.utilization).toBe(0.65);
    expect(limits.antigravity?.fiveHour?.utilization).toBe(1);
    expect(limits.antigravity?.pools?.["3p"]?.fiveHour?.utilization).toBe(0.1);
    expect(shownLimit(limits, NOW, "antigravity")?.limit.utilization).toBe(1);
    expect(tightestLimit(limits, NOW, ["claude"])?.limit.utilization).toBe(0.12);
  }
});

const agy = (model: string) => ({ agent: "antigravity" as const, model });
const bucket = (quota: string, utilization: number, window: string): LimitRecord => ({
  agent: "antigravity",
  scope: "models",
  quota,
  window,
  utilization,
  status: utilization === 1 ? "rejected" : "allowed",
  at: NOW,
  resetsAt: NOW + HOUR,
  samples: [],
});

describe("thread meter pool selection", () => {
  const thirdParty = ADVISORY_POOLS.find((pool) => pool.quota === "3p")!;
  it.each(["five_hour", "seven_day"])(
    "uses the active pool for both directions of %s exhaustion",
    (window) => {
      const slot = window === "five_hour" ? "fiveHour" : "weekly";
      for (const [gemini, third] of [
        [0.1, 1],
        [1, 0.1],
      ] as const) {
        const limits = limitsOf(
          [bucket("gemini", gemini, window), bucket("3p", third, window)],
          NOW,
        );
        for (const model of [
          "gemini-4-neon",
          "claude-opus-5-5",
          "claude-sonnet-5-5",
          "gpt-oss-120b-medium",
        ]) {
          const isGemini = model.startsWith("gemini");
          const expected = isGemini ? gemini : third;
          const label = isGemini ? "Antigravity (Gemini)" : "Antigravity (Claude/GPT)";
          const shown = shownLimit(limits, NOW, agy(model))!;
          expect(shown.why).toBe("agent");
          expect(shown.limit.utilization).toBe(expected);
          expect(meterButtonLabel(shown)).toContain("This thread: " + label);
          expect(meterButtonLabel(shown).includes("limit reached")).toBe(expected === 1);
          expect(meterLabel(shown)).toContain(label);
          expect(meterText(shown)).toContain(isGemini ? "Gemini" : "Claude/GPT");
          expect(meterSection(shown, "antigravity")).toEqual({
            thisThread: isGemini,
            shown: isGemini ? slot : undefined,
          });
          expect(meterSection(shown, "antigravity", thirdParty)).toEqual({
            thisThread: !isGemini,
            shown: isGemini ? undefined : slot,
          });
        }
      }
    },
  );
  it("labels Gemini as global when the active Claude/GPT pool has no reading", () => {
    const shown = shownLimit(
      limitsOf([bucket("gemini", 1, "five_hour")], NOW),
      NOW,
      agy("claude-opus-5-5"),
    )!;
    expect(meterButtonLabel(shown)).toContain("Highest: Antigravity (Gemini)");
    expect(meterSection(shown, "antigravity")).toEqual({ thisThread: false, shown: "fiveHour" });
  });
  it("keeps the popover reachable for advisory-only snapshots and past the last account expiry", () => {
    const account = { ...bucket("gemini", 0.6, "five_hour"), resetsAt: NOW + 1000 };
    for (const extra of [
      bucket("3p", 0.4, "five_hour"),
      { ...bucket("opus", 0.4, "seven_day"), agent: "claude" as const },
    ]) {
      const only = limitsOf([extra], NOW);
      const mixed = limitsOf([account, extra], NOW);
      expect(shownLimit(only, NOW, undefined)?.pool?.quota).toBe(extra.quota);
      const model = { agent: extra.agent, model: "claude-opus-5-5" };
      expect(shownLimit(only, NOW, model)).toMatchObject({
        why: "agent",
        pool: { quota: extra.quota },
      });
      expect(nextLimitChange(mixed, NOW)).toBe(NOW + 1000);
      expect(shownLimit(mixed, NOW + 1000, model)).toMatchObject({
        why: "agent",
        pool: { quota: extra.quota },
      });
      expect(shownLimit(mixed, NOW, undefined)?.limit.utilization).toBe(0.6);
      expect(shownLimit(mixed, NOW + 1000, undefined)?.pool?.quota).toBe(extra.quota);
      expect(shownLimit(mixed, NOW + HOUR, undefined)).toBeUndefined();
    }
  });
  it("attributes a Claude family window only to matching local models", () => {
    const limits = limitsOf([{ ...bucket("opus", 1, "seven_day"), agent: "claude" }], NOW);
    expect(shownLimit(limits, NOW, { agent: "claude", model: "claude-opus-5-5" })?.why).toBe(
      "agent",
    );
    expect(shownLimit(limits, NOW, { agent: "claude", model: "claude-sonnet-5-5" })?.why).toBe(
      "highest",
    );
  });
});

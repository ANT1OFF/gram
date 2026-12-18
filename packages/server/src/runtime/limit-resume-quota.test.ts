import { describe, expect, it } from "@effect/vitest";
import { LIMIT_NO_RESET_TTL_MS, type LimitRecord, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { UsageLimitReadingsShape } from "../usage/limit-readings.ts";
import { makeLimitResume, type LimitResumeDeps } from "./limit-resume.ts";
import { accountOf, limitTurnedOver, windowsOf, type EarlyReleases } from "./limit-wait.ts";
import type { Runtime } from "./runtime-state.ts";

const COPILOT = "copilot/";
const CHAT_RESET = 2_000_000;
const PREMIUM_RESET = 4_000_000;

const record = (extra: Partial<LimitRecord>): LimitRecord => ({
  agent: "copilot",
  window: "monthly",
  status: "allowed",
  utilization: 0,
  at: 3,
  samples: [],
  ...extra,
});

const chat = (extra: Partial<LimitRecord> = {}) =>
  record({ quota: "chat", resetsAt: CHAT_RESET, utilization: 0.8, ...extra });

const premium = (extra: Partial<LimitRecord> = {}) =>
  record({
    quota: "premium_interactions",
    scope: "models",
    status: "rejected",
    utilization: 1,
    resetsAt: PREMIUM_RESET,
    ...extra,
  });

/** One thread waiting on `account`'s limit until `resetsAt`, as a failed turn leaves it. */
const waiting = (account: string, resetsAt: number, since = 2): Runtime =>
  ({
    threadId: "t-wait" as ThreadId,
    limitWait: { kind: "limit", account, resetsAt, resumeAt: resetsAt, since, attempt: 0 },
  }) as unknown as Runtime;

const resumeOver = (
  readings: ReadonlyArray<LimitRecord>,
  over: {
    readonly runtimes?: ReadonlyArray<Runtime>;
    readonly limitHits?: ReadonlyArray<readonly [string, number]>;
    readonly earlyReleases?: ReadonlyArray<readonly [string, EarlyReleases]>;
  } = {},
) =>
  makeLimitResume({
    runtimes: new Map((over.runtimes ?? []).map((rt) => [rt.threadId, rt])),
    limitReadings: Option.some({
      current: Effect.succeed(readings),
      all: Effect.succeed(readings),
    } as unknown as UsageLimitReadingsShape),
    limitHits: new Map(over.limitHits ?? []),
    hitResets: new Map(),
    earlyReleases: new Map(over.earlyReleases ?? []),
  } as unknown as LimitResumeDeps);

describe("an account's retry spacing, with a quota that stops only some models", () => {
  const released: EarlyReleases = {
    at: 1,
    count: 2,
    windows: windowsOf([chat({ at: 1 }), premium({ at: 1 })], COPILOT),
  };

  it("isn't a turned-over window when the month's resets haven't moved", () => {
    expect(limitTurnedOver([chat(), premium()], COPILOT, released, 3)).toBe(false);
  });

  it("still sees the account's own quota turn over", () => {
    const moved = chat({ resetsAt: CHAT_RESET + 30 * 24 * 3_600_000 });
    expect(limitTurnedOver([moved, premium()], COPILOT, released, 3)).toBe(true);
  });

  it.effect("keeps a waiting thread held until its spacing has passed", () =>
    Effect.gen(function* () {
      const resume = resumeOver([chat(), premium()], {
        runtimes: [waiting(COPILOT, 9_000_000)],
        limitHits: [[COPILOT, 2]],
        earlyReleases: [[COPILOT, released]],
      });
      expect(yield* resume.limitedUntil(COPILOT, 3)).toBe(9_000_000);
    }),
  );
});

it.effect("only gates models drawing from the rejected Antigravity pool", () =>
  Effect.gen(function* () {
    const agent = "antigravity";
    const key = (model: string) => accountOf({ agent, model });
    for (const quota of ["3p", "gemini"]) {
      const resume = resumeOver([
        record({
          agent,
          quota,
          scope: "models",
          window: "seven_day",
          status: "rejected",
          utilization: 1,
          resetsAt: PREMIUM_RESET,
        }),
      ]);
      for (const model of ["gemini-4-neon", "claude-opus", "gpt-5"]) {
        expect(yield* resume.limitedUntil(key(model), 4)).toBe(
          (quota === "gemini") === model.startsWith("gemini") ? PREMIUM_RESET : undefined,
        );
      }
    }
  }),
);

describe("a rejection that names no reset", () => {
  it.effect("holds a Copilot account quota for as long as the reading stands", () =>
    Effect.gen(function* () {
      const { resetsAt: _, ...noReset } = chat({ status: "rejected", utilization: 1, at: 1 });
      const resume = resumeOver([noReset]);
      expect(yield* resume.limitedUntil(COPILOT, 3)).toBe(1 + LIMIT_NO_RESET_TTL_MS);
      expect(yield* resume.limitedUntil(COPILOT, 2 + LIMIT_NO_RESET_TTL_MS)).toBeUndefined();
    }),
  );

  it.effect("never holds on a quota that stops only some models", () =>
    Effect.gen(function* () {
      const { resetsAt: _, ...noReset } = premium({ at: 1 });
      expect(yield* resumeOver([noReset]).limitedUntil(COPILOT, 3)).toBeUndefined();
    }),
  );

  for (const agent of ["claude", "codex"] as const)
    it.effect(`${agent}'s holds as before: by its turn's wait, never by the reading alone`, () =>
      Effect.gen(function* () {
        const account = `${agent}/`;
        const reading: LimitRecord = {
          agent,
          window: "five_hour",
          status: "rejected",
          utilization: 1,
          at: 1,
          samples: [],
        };
        expect(yield* resumeOver([reading]).limitedUntil(account, 3)).toBeUndefined();
        const held = resumeOver([reading], { runtimes: [waiting(account, 1_800_002)] });
        expect(yield* held.limitedUntil(account, 3)).toBe(1_800_002);
      }),
    );
});

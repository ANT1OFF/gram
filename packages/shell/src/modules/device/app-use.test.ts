import type { DeviceAppAction, DeviceCapability } from "@gram/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  APP_STEPS_MOST,
  type AppPayload,
  type AppSession,
  type AppStep,
  type AppUse,
  type GateApp,
} from "./app-use.ts";
import { type AskAnswer, type AskRequest, makeDeviceGate } from "./gate.ts";
import { makeGrantLedger } from "./grants.ts";
import { devicePrivateKeyFrom, generateDeviceKey } from "./keys.ts";
import { makeAskLimits } from "./limits.ts";
import type { DeviceLogEntry } from "./log.ts";

const ORIGIN = "https://gram.example.com";
const WORKSPACE = "w1";
const NUMBERS = "a-0123456789abcdef";
const NOTES = "a-fedcba9876543210";
const LOOK: DeviceAppAction = { kind: "look" };
const OPEN: DeviceAppAction = { kind: "open" };

const setUp = () => {
  const clock = { now: 1_800_000_000_000 };
  const grants = makeGrantLedger(
    devicePrivateKeyFrom(generateDeviceKey().privateKeyPem),
    () => clock.now,
  );
  const state = {
    present: true,
    capabilities: ["read", "exec"] as Array<DeviceCapability>,
    apps: new Map<string, GateApp>([
      [NUMBERS, { label: "Numbers", identity: "com.apple.iWork.Numbers" }],
      [NOTES, { label: "Notes", identity: "com.apple.Notes" }],
    ]),
    answer: async (request: AskRequest): Promise<AskAnswer> => ({
      allowed: true,
      hash: request.hash,
    }),
  };
  const asked: Array<AskRequest> = [];
  const opened: Array<AppUse> = [];
  const steps: Array<AppStep> = [];
  const overs: Array<AbortController> = [];
  const log: Array<DeviceLogEntry> = [];
  const act = vi.fn<AppSession["act"]>(async (step) => {
    steps.push(step);
    return { kind: "seen", title: "Budget", text: "[1] cell" };
  });
  const gate = makeDeviceGate({
    origin: ORIGIN,
    workspace: WORKSPACE,
    personId: "ada",
    folders: () => new Map(),
    apps: {
      lent: () => state.apps,
      host: {
        open: async (use) => {
          opened.push(use);
          const over = new AbortController();
          overs.push(over);
          return { act, end: () => over.abort("ended"), over: over.signal };
        },
      },
    },
    capabilities: () => state.capabilities,
    present: () => state.present,
    grants,
    limits: makeAskLimits(() => clock.now),
    ask: (request) => {
      asked.push(request);
      return state.answer(request);
    },
    environment: () => ({ env: {}, secrets: [] }),
    log: async (entry) => log.push(entry),
    now: () => clock.now,
  });
  const mint = (thread = "t1") => grants.mint({ origin: ORIGIN, workspace: WORKSPACE, thread });
  const grant = mint();
  let count = 0;
  const use = (action: DeviceAppAction, over: Partial<AppPayload> = {}) => {
    count += 1;
    return gate.app({
      requestId: `r${count}`,
      grant,
      thread: { id: "t1", title: "Fill in the budget" },
      actor: { id: "ada", name: "Ada" },
      appId: NUMBERS,
      action,
      ...over,
    });
  };
  return { gate, clock, state, asked, opened, steps, overs, log, act, use, mint, grant };
};

describe("a thread's use of a lent app", () => {
  let at: ReturnType<typeof setUp>;
  beforeEach(() => {
    at = setUp();
  });

  it("asks once, then takes each step without asking again", async () => {
    expect(await at.use(OPEN, { reason: "to add a row" })).toEqual({
      kind: "seen",
      title: "Budget",
      text: "[1] cell",
      until: at.grant.grant.expiresAt,
    });
    expect(await at.use({ kind: "type", text: "hunter2" })).toMatchObject({ kind: "seen" });
    expect(await at.use(OPEN)).toMatchObject({ kind: "seen" });
    expect(at.asked).toHaveLength(1);
    expect(at.asked[0]).toMatchObject({
      folderLabel: "Numbers",
      reason: "to add a row",
      approval: { kind: "app", target: "com.apple.iWork.Numbers", timeoutMs: 600_000 },
    });
    expect(at.opened).toMatchObject([{ lastsMs: 600_000, until: at.grant.grant.expiresAt }]);
    expect(at.steps.map(({ kind }) => kind)).toEqual(["look", "type", "look"]);
  });

  it("records each step, and never what was typed", async () => {
    await at.use(OPEN);
    await at.use({ kind: "type", text: "hunter2" });
    await at.use({ kind: "key", key: "h" });
    await at.use({ kind: "key", key: "s", modifiers: ["cmd"] });
    await at.use({ kind: "click", at: { x: 3, y: 4 } });
    await at.use(LOOK);
    await at.use({ kind: "close" });
    expect(at.log.map(({ kind, what, answer }) => [kind, what, answer])).toEqual([
      ["app", "Numbers: open", "allowed"],
      ["app", "Numbers: type 7 characters", "allowed"],
      ["app", "Numbers: press a character", "allowed"],
      ["app", "Numbers: press cmd+s", "allowed"],
      ["app", "Numbers: click 3, 4", "allowed"],
      ["app", "Numbers: close", "allowed"],
    ]);
  });

  it("does nothing in an app nobody said yes to", async () => {
    expect(await at.use(LOOK)).toEqual({ kind: "refused", why: "app-not-open" });
    at.state.answer = async () => ({ allowed: false });
    expect(await at.use(OPEN)).toEqual({ kind: "refused", why: "not-allowed-by-person" });
    expect(await at.use(LOOK)).toEqual({ kind: "refused", why: "app-not-open" });
    expect(at.opened).toEqual([]);
  });

  it("keeps a yes to its app, its thread and its message", async () => {
    await at.use(OPEN);
    const elsewhere = { id: "t2", title: "Other" };
    expect(await at.use(LOOK, { appId: NOTES })).toMatchObject({ why: "app-not-open" });
    expect(await at.use(LOOK, { grant: at.mint() })).toMatchObject({ why: "app-not-open" });
    expect(await at.use(LOOK, { grant: at.mint("t2"), thread: elsewhere })).toMatchObject({
      why: "app-not-open",
    });
    expect(await at.use(OPEN, { appId: NOTES })).toMatchObject({ why: "app-busy" });
    expect(await at.use(LOOK, { actor: { id: "bo", name: "Bo" } })).toMatchObject({
      why: "not-for-this-person",
    });
    expect(at.steps).toHaveLength(1);
  });

  it("refuses an app that isn't lent, or no longer is", async () => {
    expect(await at.use(OPEN, { appId: "a-0000000000000000" })).toMatchObject({
      why: "app-not-lent",
    });
    expect(at.asked).toEqual([]);
    at.state.answer = async (request) => {
      at.state.apps.clear();
      return { allowed: true, hash: request.hash };
    };
    expect(await at.use(OPEN)).toMatchObject({ why: "app-not-lent" });
    expect(at.opened).toEqual([]);
  });

  it("lets the app go for good once the person stops it", async () => {
    await at.use(OPEN);
    at.overs[0]?.abort("stopped");
    expect(await at.use(LOOK)).toEqual({ kind: "refused", why: "app-stopped" });
    expect(await at.use(OPEN)).toEqual({ kind: "refused", why: "app-stopped" });
    expect(at.asked).toHaveLength(1);
  });

  it("says a step that was cut off by Stop was stopped", async () => {
    await at.use(OPEN);
    at.act.mockImplementationOnce(async () => {
      at.overs[0]?.abort("stopped");
      throw new Error("gone");
    });
    expect(await at.use(LOOK)).toEqual({ kind: "refused", why: "app-stopped" });
  });

  it("ends as the person steps away, and asks again after", async () => {
    await at.use(OPEN);
    at.gate.stopAll("away");
    expect(at.overs[0]?.signal.aborted).toBe(true);
    at.state.present = false;
    expect(await at.use(LOOK)).toMatchObject({ why: "away" });
    at.state.present = true;
    expect(await at.use(LOOK)).toMatchObject({ why: "app-not-open" });
    await at.use(OPEN);
    expect(at.asked).toHaveLength(2);
  });

  it("ends when the message's time is up", async () => {
    vi.useFakeTimers();
    try {
      await at.use(OPEN);
      at.clock.now += 600_000;
      expect(await at.use(LOOK)).toMatchObject({ why: "no-grant" });
      await vi.advanceTimersByTimeAsync(600_000);
      expect(at.overs[0]?.signal.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("covers a bounded number of steps", async () => {
    await at.use(OPEN);
    for (let step = 1; step < APP_STEPS_MOST; step++)
      expect(await at.use(LOOK)).toMatchObject({ kind: "seen" });
    expect(await at.use(LOOK)).toMatchObject({ why: "too-many-requests" });
  });

  it("lets go of an app that opened after its request was taken back", async () => {
    const { promise, resolve: answer } = Promise.withResolvers<AskAnswer>();
    at.state.answer = () => promise;
    const opening = at.use(OPEN);
    await vi.waitFor(() => expect(at.asked).toHaveLength(1));
    at.gate.cancel("r1");
    answer({ allowed: true, hash: at.asked[0]?.hash ?? "" });
    expect(await opening).toMatchObject({ kind: "refused" });
    expect(at.opened).toEqual([]);
    expect(await at.use(LOOK)).toMatchObject({ why: "app-not-open" });
  });

  it("offers nothing where nothing drives apps", async () => {
    const gate = makeDeviceGate({
      origin: ORIGIN,
      workspace: WORKSPACE,
      personId: "ada",
      folders: () => new Map(),
      capabilities: () => ["read", "exec"],
      present: () => true,
      grants: { mint: at.mint as never, holds: () => true, withdraw: () => {}, size: () => 0 },
      limits: makeAskLimits(() => 0),
      ask: async (request) => ({ allowed: true, hash: request.hash }),
      environment: () => ({ env: {}, secrets: [] }),
      log: async () => undefined,
      now: () => 0,
    });
    expect(
      await gate.app({
        requestId: "r1",
        grant: at.grant,
        thread: { id: "t1", title: "" },
        actor: { id: "ada", name: "Ada" },
        appId: NUMBERS,
        action: OPEN,
      }),
    ).toEqual({ kind: "refused", why: "app-not-lent" });
  });
});

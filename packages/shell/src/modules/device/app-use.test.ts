import {
  DEVICE_APP_TASK_MOST_MS,
  DEVICE_COMMAND_APP_MOST_MS,
  DEVICE_QUEUE_WAIT_MOST_MS,
  type DeviceAppAction,
  type DeviceAppRefused,
  type DeviceCapability,
} from "@gram/contracts";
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
const CLOSE: DeviceAppAction = { kind: "close" };
const task = (...apps: Array<string>): DeviceAppAction => ({ kind: "open", task: { apps } });

const setUp = () => {
  const clock = { now: 1_800_000_000_000 };
  const grants = makeGrantLedger(
    devicePrivateKeyFrom(generateDeviceKey().privateKeyPem),
    () => clock.now,
  );
  const state = {
    present: true,
    unlocked: true,
    stoppedWhileOpening: false,
    opens: undefined as DeviceAppRefused | undefined,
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
  const over = vi.fn();
  const act = vi.fn<AppSession["act"]>(async (_app, step) => {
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
      over,
      host: {
        open: async (use) => {
          if (state.stoppedWhileOpening) return { kind: "refused", why: "app-stopped" };
          opened.push(use);
          if (state.opens !== undefined) return state.opens;
          const ending = new AbortController();
          overs.push(ending);
          return { act, end: () => ending.abort("ended"), over: ending.signal };
        },
      },
    },
    capabilities: () => state.capabilities,
    present: () => state.present && state.unlocked,
    unlocked: () => state.unlocked,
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
  const use = (action: DeviceAppAction, fields: Partial<AppPayload> = {}) => {
    count += 1;
    return gate.app({
      requestId: `r${count}`,
      grant,
      thread: { id: "t1", title: "Fill in the budget" },
      actor: { id: "ada", name: "Ada" },
      appId: NUMBERS,
      action,
      ...fields,
    });
  };
  return { gate, clock, state, asked, opened, steps, overs, log, act, over, use, mint, grant };
};

describe("apps that don't start", () => {
  const CANT = { kind: "refused", why: "app-unavailable", cantStart: true } as const;

  it("aren't asked about again for the same message, whichever app, and are for the next", async () => {
    const at = setUp();
    at.state.opens = CANT;
    expect(await at.use(OPEN)).toEqual(CANT);
    expect(await at.use(OPEN)).toEqual(CANT);
    expect(await at.use(OPEN, { appId: NOTES })).toEqual(CANT);
    expect(await at.use(task(NUMBERS, NOTES))).toEqual(CANT);
    expect(at.asked).toHaveLength(1);
    expect(at.opened).toHaveLength(1);
    at.state.opens = undefined;
    expect(await at.use(OPEN, { grant: at.mint() })).toMatchObject({ kind: "seen" });
    expect(at.asked).toHaveLength(2);
  });

  it("are asked about again when the next try may work", async () => {
    const at = setUp();
    at.state.opens = { kind: "refused", why: "app-failed" };
    expect(await at.use(OPEN)).toEqual({ kind: "refused", why: "app-failed" });
    at.state.opens = undefined;
    expect(await at.use(OPEN)).toMatchObject({ kind: "seen" });
    expect(at.asked).toHaveLength(2);
  });
});

describe("a yes for as long as the task lasts", () => {
  let at: ReturnType<typeof setUp>;
  beforeEach(() => {
    at = setUp();
  });

  it("asks once for every app, and takes steps in each", async () => {
    expect(await at.use(task(NUMBERS, NOTES))).toMatchObject({
      kind: "seen",
      until: at.clock.now + DEVICE_APP_TASK_MOST_MS,
    });
    expect(at.asked).toMatchObject([
      {
        folderLabel: "Numbers, Notes",
        use: { apps: 2, task: true, until: at.clock.now + DEVICE_APP_TASK_MOST_MS },
        approval: {
          target: '["com.apple.iWork.Numbers","com.apple.Notes"]',
          timeoutMs: DEVICE_APP_TASK_MOST_MS,
        },
      },
    ]);
    await at.use({ kind: "type", text: "x" }, { appId: NOTES });
    await at.use(LOOK);
    expect(at.act.mock.calls.map(([app, { kind }]) => [app, kind])).toEqual([
      [NUMBERS, "look"],
      [NOTES, "type"],
      [NUMBERS, "look"],
    ]);
    expect([...(at.opened[0]?.apps.keys() ?? [])]).toEqual([NUMBERS, NOTES]);
    expect(at.log.map(({ what }) => what)).toEqual([
      "Numbers, Notes: open",
      "Notes: type 1 characters",
    ]);
  });

  it("outlasts the message's grant and a still mouse, for nothing but the apps", async () => {
    await at.use(task(NUMBERS));
    at.clock.now += 3_600_000;
    at.state.present = false;
    expect(await at.use(LOOK)).toMatchObject({ kind: "seen" });
    expect(await at.use(LOOK, { appId: NOTES })).toMatchObject({ why: "away" });
    expect(await at.use(LOOK, { actor: { id: "bo", name: "Bo" } })).toMatchObject({
      why: "not-for-this-person",
    });
    at.state.unlocked = false;
    expect(await at.use(LOOK)).toMatchObject({ why: "away" });
  });

  it("ends at the latest two hours after the message, whatever the server says", async () => {
    vi.useFakeTimers();
    try {
      at.clock.now += 60_000;
      await at.use(task(NUMBERS));
      expect(at.opened[0]?.lastsMs).toBe(DEVICE_APP_TASK_MOST_MS - 60_000);
      at.clock.now += DEVICE_APP_TASK_MOST_MS - 60_000;
      expect(await at.use(LOOK)).toMatchObject({ why: "no-grant" });
      await vi.advanceTimersByTimeAsync(DEVICE_APP_TASK_MOST_MS);
      expect(at.overs[0]?.signal.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends no later for a message that waited, but has the ten minutes left at the least", async () => {
    const from = at.clock.now;
    const waitedMs = DEVICE_QUEUE_WAIT_MOST_MS;
    at.clock.now += waitedMs;
    const until = from + DEVICE_APP_TASK_MOST_MS;
    expect(await at.use(task(NUMBERS), { waitedMs })).toMatchObject({ kind: "seen", until });
    at = setUp();
    at.state.apps.set(NOTES, { label: "Shell", identity: "com.example.shell", commands: true });
    at.clock.now += waitedMs;
    expect(await at.use(task(NOTES), { waitedMs, appId: NOTES })).toMatchObject({
      until: from + waitedMs + 600_000,
    });
  });

  it("says which app can run any command, and lasts an hour at most with one", async () => {
    at.state.apps.set(NOTES, { label: "Shell", identity: "com.example.shell", commands: true });
    const until = at.clock.now + DEVICE_COMMAND_APP_MOST_MS;
    expect(await at.use(task(NUMBERS, NOTES))).toMatchObject({ kind: "seen", until });
    expect(at.asked[0]?.use).toEqual({ apps: 2, until, task: true, commands: ["Shell"] });
    expect(at.opened[0]?.lastsMs).toBe(DEVICE_COMMAND_APP_MOST_MS);
  });

  it("opens nothing when an app turns out to run any command after the person was asked", async () => {
    at.state.answer = async ({ hash }) => {
      at.state.apps.set(NUMBERS, {
        label: "Numbers",
        identity: "com.apple.iWork.Numbers",
        commands: true,
      });
      return { allowed: true, hash };
    };
    expect(await at.use(task(NUMBERS))).toMatchObject({ why: "app-not-lent" });
    expect(at.opened).toEqual([]);
  });

  it("asks again for another app, and lets the first ones go only after a yes", async () => {
    await at.use(task(NUMBERS));
    at.state.answer = async () => ({ allowed: false });
    expect(await at.use(task(NUMBERS, NOTES))).toMatchObject({ why: "not-allowed-by-person" });
    expect(await at.use(LOOK)).toMatchObject({ kind: "seen" });
    at.state.answer = async ({ hash }) => ({ allowed: true, hash });
    expect(await at.use(task(NUMBERS, NOTES), { grant: at.mint() })).toMatchObject({
      kind: "seen",
    });
    expect(at.overs.map(({ signal }) => signal.aborted)).toEqual([true, false]);
    const elsewhere = { grant: at.mint("t2"), thread: { id: "t2", title: "Other" } };
    expect(await at.use(task(NUMBERS), elsewhere)).toMatchObject({ why: "app-busy" });
  });

  it("asks for nothing when one of the apps isn't lent", async () => {
    expect(await at.use(task(NUMBERS, "a-0000000000000000"))).toMatchObject({
      why: "app-not-lent",
    });
    expect(at.asked).toEqual([]);
  });

  it("is over at once on Stop, for every app and later messages of before", async () => {
    await at.use(task(NUMBERS, NOTES));
    const later = at.mint();
    at.overs[0]?.abort("stopped");
    expect(await at.use(LOOK, { appId: NOTES })).toMatchObject({ why: "app-stopped" });
    expect(await at.use(task(NUMBERS), { grant: later })).toMatchObject({ why: "no-grant" });
    expect(at.over).toHaveBeenCalledOnce();
  });

  it("counts a Stop while the apps were opening for the same", async () => {
    at.state.stoppedWhileOpening = true;
    expect(await at.use(task(NUMBERS))).toMatchObject({ why: "app-stopped" });
    at.state.stoppedWhileOpening = false;
    expect(await at.use(task(NUMBERS))).toMatchObject({ why: "app-stopped" });
    expect(at.asked).toHaveLength(1);
  });

  it("lets go on a close without waiting for the step before it", async () => {
    await at.use(task(NUMBERS));
    const { promise, resolve } = Promise.withResolvers<never>();
    at.act.mockReturnValueOnce(promise);
    const slow = at.use(LOOK);
    expect(await at.use(CLOSE)).toEqual({ kind: "closed" });
    expect(at.overs[0]?.signal.aborted).toBe(true);
    expect(at.gate.usingAnApp()).toBe(false);
    resolve(undefined as never);
    await slow.catch(() => undefined);
  });
});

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

  it("lasts ten minutes from when the turn took a message that waited", async () => {
    const waitedMs = 30 * 60_000;
    const until = at.clock.now + waitedMs + 600_000;
    at.clock.now += waitedMs;
    expect(await at.use(OPEN)).toMatchObject({ why: "no-grant" });
    expect(await at.use(OPEN, { waitedMs })).toMatchObject({ kind: "seen", until });
    expect(at.asked[0]?.use).toMatchObject({ until });
    expect(at.opened[0]?.lastsMs).toBe(600_000);
    for (let step = 1; step < APP_STEPS_MOST; step++) await at.use(LOOK, { waitedMs });
    expect(await at.use(LOOK, { waitedMs })).toMatchObject({ why: "too-many-requests" });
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

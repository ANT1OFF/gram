import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeviceCapability, DeviceExecEvent, SignedTurnGrant } from "@gram/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkLendable } from "./folders.ts";
import {
  type AskAnswer,
  type AskRequest,
  type DeviceGateOptions,
  type ExecPayload,
  type GateFolder,
  makeDeviceGate,
  UNASKED_LOG_WINDOW_MS,
  UNASKED_LOGGED_PER_WINDOW,
  UNASKED_WHAT_MOST,
} from "./gate.ts";
import { makeGrantLedger } from "./grants.ts";
import { devicePrivateKeyFrom, generateDeviceKey, mintTurnGrant } from "./keys.ts";
import {
  ASKS_PER_WINDOW,
  ASKS_WAITING_PER_THREAD,
  makeAskLimits,
  REFUSALS_IN_A_ROW,
  RUNNING_UNASKED_MOST,
} from "./limits.ts";
import type { DeviceLogEntry } from "./log.ts";

const ORIGIN = "https://gram.example.com";
const WORKSPACE = "w1";
const FOLDER_ID = "f-0123456789abcdef";

let base: string;
let home: string;
let app: string;

beforeEach(async () => {
  base = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "gram-gate-")));
  home = join(base, "home", "ada");
  app = join(home, "code", "app");
  await fs.mkdir(join(app, "src"), { recursive: true });
  await fs.writeFile(join(app, "README.md"), "hello");
  await fs.writeFile(join(app, ".env"), "TOKEN=x");
});
afterEach(async () => {
  await fs.rm(base, { recursive: true, force: true });
});

const allowAll = async (request: AskRequest): Promise<AskAnswer> => ({
  allowed: true,
  hash: request.hash,
});

/** A fake ask window: answers as told, and records what it was shown. */
const window = () => {
  const shown: Array<AskRequest> = [];
  const withdrawn: Array<AskRequest> = [];
  let answer: (request: AskRequest) => Promise<AskAnswer> = allowAll;
  return {
    shown,
    withdrawn,
    answer: (next: (request: AskRequest) => Promise<AskAnswer>) => {
      answer = next;
    },
    ask: (request: AskRequest, signal: AbortSignal) => {
      shown.push(request);
      signal.addEventListener("abort", () => withdrawn.push(request), { once: true });
      return answer(request);
    },
  };
};

const setUp = async (more: Partial<DeviceGateOptions> = {}) => {
  const key = devicePrivateKeyFrom(generateDeviceKey().privateKeyPem);
  const clock = { now: 1_800_000_000_000 };
  const grants = makeGrantLedger(key, () => clock.now);
  const limits = makeAskLimits(() => clock.now);
  const lent = await checkLendable(app, { home, ownFolders: [], agentHomes: [] });
  if (!lent.ok) throw new Error(lent.why);
  const folder: GateFolder = {
    path: lent.path,
    device: lent.device,
    inode: lent.inode,
    bounds: { home, ownFolders: [], agentHomes: [] },
    label: "app",
  };
  const log: Array<DeviceLogEntry> = [];
  const asks = window();
  const state = {
    present: true,
    awake: true,
    lent: true,
    capabilities: ["read", "exec"] as Array<DeviceCapability>,
  };
  const gate = makeDeviceGate({
    origin: ORIGIN,
    workspace: WORKSPACE,
    personId: "ada",
    folders: () => new Map(state.lent ? [[FOLDER_ID, folder]] : []),
    capabilities: () => state.capabilities,
    present: () => state.present,
    awake: () => state.awake,
    grants,
    limits,
    ask: asks.ask,
    environment: () => ({ env: { PATH: process.env.PATH ?? "/bin" }, secrets: ["hunter2hunter2"] }),
    log: async (entry) => {
      log.push(entry);
    },
    now: () => clock.now,
    ...more,
  });
  const grant = grants.mint({ origin: ORIGIN, workspace: WORKSPACE, thread: "t1" });
  const by = (requestId: string, over: Partial<ExecPayload> = {}) => ({
    requestId,
    grant,
    thread: { id: "t1", title: "Fix the build" },
    actor: { id: "ada", name: "Ada" },
    folderId: FOLDER_ID,
    ...over,
  });
  const exec = async (payload: ExecPayload) => {
    const events: Array<DeviceExecEvent> = [];
    await gate.exec(payload, (event) => events.push(event));
    return events;
  };
  return { key, grants, limits, gate, asks, log, state, clock, grant, by, exec, folder };
};

/** Waits until the window has been shown `count` asks. */
const shownAsks = (asks: { shown: ReadonlyArray<unknown> }, count: number) =>
  vi.waitFor(() => expect(asks.shown).toHaveLength(count), { timeout: 5_000, interval: 10 });

const outputOf = (events: ReadonlyArray<DeviceExecEvent>) =>
  events
    .filter((event) => event.kind === "output")
    .map((event) => (event.kind === "output" ? event.text : ""))
    .join("");

describe.skipIf(process.platform === "win32")("the device's gate", () => {
  it("runs a command the person allowed, in the folder, and redacts what it prints", async () => {
    const { exec, by, asks, log } = await setUp();
    const events = await exec({ ...by("r1"), cwd: "src", command: "pwd; echo hunter2hunter2" });
    expect(events.map((event) => event.kind)).toEqual(["asked", "started", "output", "exit"]);
    expect(outputOf(events)).toBe(`${join(app, "src")}\n[removed by Gram]\n`);
    expect(events.at(-1)).toMatchObject({ kind: "exit", code: 0 });
    const [shown] = asks.shown;
    expect(shown?.approval).toMatchObject({
      origin: ORIGIN,
      workspace: WORKSPACE,
      kind: "exec",
      folder: app,
      target: join(app, "src"),
      command: "pwd; echo hunter2hunter2",
      timeoutMs: 120_000,
    });
    expect(log).toMatchObject([{ kind: "exec", answer: "allowed", exitCode: 0, folder: app }]);
  });

  it("runs nothing when the person refuses, or allows something other than what was shown", async () => {
    const { exec, by, asks, folder } = await setUp();
    asks.answer(async () => ({ allowed: false }));
    const marker = join(folder.path, "ran");
    expect(await exec({ ...by("r1"), command: `touch ${marker}` })).toEqual([
      { kind: "asked" },
      { kind: "refused", why: "not-allowed-by-person" },
    ]);
    asks.answer(async () => ({ allowed: true, hash: "0".repeat(64) }));
    expect((await exec({ ...by("r2"), command: `touch ${marker}` })).at(-1)).toEqual({
      kind: "refused",
      why: "not-allowed-by-person",
    });
    await expect(fs.stat(marker)).rejects.toThrow();
  });

  it("refuses, before any ask, a request for someone else, without a grant, or while away", async () => {
    const { exec, by, asks, state, key, grants } = await setUp();
    expect(
      await exec({ ...by("r1", { actor: { id: "bo", name: "Ada" } }), command: "ls" }),
    ).toEqual([{ kind: "refused", why: "not-for-this-person" }]);
    const forged = mintTurnGrant(
      key,
      { origin: ORIGIN, workspace: WORKSPACE, thread: "t1" },
      1_800_000_000_000,
    );
    expect(await exec({ ...by("r2", { grant: forged }), command: "ls" })).toEqual([
      { kind: "refused", why: "no-grant" },
    ]);
    expect(
      await exec({ ...by("r3", { thread: { id: "t2", title: "Other" } }), command: "ls" }),
    ).toEqual([{ kind: "refused", why: "no-grant" }]);
    grants.withdraw({});
    expect(await exec({ ...by("r4"), command: "ls" })).toEqual([
      { kind: "refused", why: "no-grant" },
    ]);
    state.present = false;
    expect(await exec({ ...by("r5"), command: "ls" })).toEqual([{ kind: "refused", why: "away" }]);
    expect(asks.shown).toHaveLength(0);
  });

  it("refuses a command where lending is read only, and an oversized one", async () => {
    const { exec, by, state } = await setUp();
    expect(await exec({ ...by("r1"), command: "x".repeat(9000) })).toEqual([
      { kind: "refused", why: "too-large" },
    ]);
    state.capabilities = ["read"];
    expect(await exec({ ...by("r2"), command: "ls" })).toEqual([
      { kind: "refused", why: "read-only" },
    ]);
  });

  it("refuses a folder or path outside what is lent, and counts it against the server", async () => {
    const { exec, by, gate, asks } = await setUp();
    expect(await exec({ ...by("r1", { folderId: "f-ffffffffffffffff" }), command: "ls" })).toEqual([
      { kind: "refused", why: "outside-folders" },
    ]);
    expect(await exec({ ...by("r2"), cwd: "..", command: "ls" })).toEqual([
      { kind: "refused", why: "outside-folders" },
    ]);
    expect(await gate.read({ ...by("r3"), path: ".env", maxBytes: 10 })).toEqual({
      kind: "refused",
      why: "credential-path",
    });
    for (let index = 4; index < 21; index += 1)
      await gate.read({ ...by(`r${index}`), path: "nope", maxBytes: 10 });
    // Twenty path refusals in ten minutes, and the server is told it asks too much.
    expect(await gate.read({ ...by("r21"), path: "README.md", maxBytes: 10 })).toEqual({
      kind: "refused",
      why: "too-many-requests",
    });
    expect(asks.shown).toHaveLength(0);
  });

  it("reads and lists only after an ask that shows the real path", async () => {
    const { gate, by, asks } = await setUp();
    const read = await gate.read({ ...by("r1"), path: "README.md", maxBytes: 100 });
    expect(read).toEqual({
      kind: "read",
      allowed: "once",
      data: Buffer.from("hello").toString("base64"),
      truncated: false,
    });
    expect(asks.shown[0]?.approval).toMatchObject({ kind: "read", target: join(app, "README.md") });
    expect(asks.shown[0]?.size).toBe(5);
    const listed = await gate.list({ ...by("r2"), path: "", limit: 10 });
    expect(listed).toEqual({
      kind: "listed",
      allowed: "once",
      entries: [
        { name: "README.md", kind: "file", size: 5 },
        { name: "src", kind: "folder" },
      ],
      truncated: false,
    });
  });

  it("refuses a read whose file moved after the person allowed it", async () => {
    const { gate, by, asks, folder } = await setUp();
    await fs.writeFile(join(folder.path, "a.txt"), "a");
    await fs.writeFile(join(folder.path, "b.txt"), "b");
    await fs.symlink(join(folder.path, "a.txt"), join(folder.path, "current"));
    asks.answer(async (request) => {
      await fs.rm(join(folder.path, "current"));
      await fs.symlink(join(folder.path, "b.txt"), join(folder.path, "current"));
      return { allowed: true, hash: request.hash };
    });
    expect(await gate.read({ ...by("r1"), path: "current", maxBytes: 10 })).toEqual({
      kind: "refused",
      why: "outside-folders",
    });
  });

  it("refuses a command whose folder moved after the person allowed it", async () => {
    const { exec, by, asks, folder } = await setUp();
    await fs.mkdir(join(folder.path, "other"));
    await fs.symlink(join(folder.path, "src"), join(folder.path, "here"));
    asks.answer(async (request) => {
      await fs.rm(join(folder.path, "here"));
      await fs.symlink(join(folder.path, "other"), join(folder.path, "here"));
      return { allowed: true, hash: request.hash };
    });
    expect((await exec({ ...by("r1"), cwd: "here", command: "pwd" })).at(-1)).toEqual({
      kind: "refused",
      why: "outside-folders",
    });
  });

  it("takes a request once: a repeat joins it, and a changed repeat is refused", async () => {
    const { gate, by, asks } = await setUp();
    const held: Array<() => void> = [];
    asks.answer(
      (request) =>
        new Promise((done) => {
          held.push(() => done({ allowed: true, hash: request.hash }));
        }),
    );
    const first: Array<DeviceExecEvent> = [];
    const second: Array<DeviceExecEvent> = [];
    const one = gate.exec({ ...by("r1"), command: "echo once" }, (event) => first.push(event));
    await shownAsks(asks, 1);
    const two = gate.exec({ command: "echo once", ...by("r1") }, (event) => second.push(event));
    const changed: Array<DeviceExecEvent> = [];
    await gate.exec({ ...by("r1"), command: "echo twice" }, (event) => changed.push(event));
    expect(changed).toEqual([{ kind: "refused", why: "changed-request" }]);
    for (const release of held) release();
    await Promise.all([one, two]);
    expect(asks.shown).toHaveLength(1);
    expect(outputOf(first)).toBe("once\n");
    expect(second).toEqual(first);
    // After it ended, a repeat answers with how it ended, without asking again.
    const third: Array<DeviceExecEvent> = [];
    await gate.exec({ ...by("r1"), command: "echo once" }, (event) => third.push(event));
    expect(third).toEqual(first);
    expect(asks.shown).toHaveLength(1);
    asks.answer(allowAll);
    const read = await gate.read({ ...by("r2"), path: "README.md", maxBytes: 10 });
    expect(await gate.read({ ...by("r2"), path: "README.md", maxBytes: 10 })).toEqual(read);
    expect(await gate.read({ ...by("r2"), path: "README.md", maxBytes: 11 })).toEqual({
      kind: "refused",
      why: "changed-request",
    });
  });

  it("withdraws an ask the server takes back, and stops a command it cancels", async () => {
    const { gate, by, asks } = await setUp();
    asks.answer(() => new Promise(() => undefined));
    const events: Array<DeviceExecEvent> = [];
    const waiting = gate.exec({ ...by("r1"), command: "echo never" }, (event) =>
      events.push(event),
    );
    await new Promise((later) => setTimeout(later, 20));
    gate.cancel("r1");
    await waiting;
    expect(events).toEqual([{ kind: "asked" }]);
    expect(asks.withdrawn).toHaveLength(1);
    asks.answer(allowAll);
    const running: Array<DeviceExecEvent> = [];
    const started = Date.now();
    const work = gate.exec({ ...by("r2"), command: "sleep 30" }, (event) => running.push(event));
    await new Promise((later) => setTimeout(later, 200));
    gate.cancel("r2");
    await work;
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(running.at(-1)).toMatchObject({ kind: "exit", signal: "SIGTERM" });
    gate.cancel("unknown");
  });

  it("refuses an ask nobody answers in time", async () => {
    const { exec, by, asks } = await setUp({ askWaitMs: 50 });
    asks.answer(() => new Promise(() => undefined));
    expect((await exec({ ...by("r1"), command: "ls" })).at(-1)).toEqual({
      kind: "refused",
      why: "not-answered",
    });
    expect(asks.withdrawn).toHaveLength(1);
  });

  it("refuses everything waiting when the person steps away, without counting it", async () => {
    const { gate, by, asks, limits } = await setUp();
    asks.answer(() => new Promise(() => undefined));
    const events: Array<DeviceExecEvent> = [];
    const waiting = gate.exec({ ...by("r1"), command: "ls" }, (event) => events.push(event));
    const reading = gate.read({ ...by("r2"), path: "README.md", maxBytes: 10 });
    await shownAsks(asks, 2);
    gate.stopAll("away");
    await waiting;
    expect(events.at(-1)).toEqual({ kind: "refused", why: "away" });
    expect(await reading).toEqual({ kind: "refused", why: "away" });
    expect(asks.withdrawn).toHaveLength(2);
    expect(limits.waiting()).toBe(0);
    expect(limits.paused()).toBe(false);
  });

  it("pauses the server after three refused in a row", async () => {
    const { exec, by, asks } = await setUp();
    asks.answer(async () => ({ allowed: false }));
    for (let index = 0; index < REFUSALS_IN_A_ROW; index += 1)
      await exec({ ...by(`r${index}`), command: "ls" });
    expect(await exec({ ...by("next"), command: "ls" })).toEqual([
      { kind: "refused", why: "paused" },
    ]);
  });

  it("shows the server's words as given, and draws the command for the window", async () => {
    const { exec, by, asks } = await setUp();
    await exec({
      ...by("r1", { othersWrote: true, anotherPerson: true }),
      command: "echo a‮b",
      reason: "To check the build",
    });
    expect(asks.shown[0]).toMatchObject({
      thread: { id: "t1", title: "Fix the build" },
      actorName: "Ada",
      reason: "To check the build",
      othersWrote: true,
      anotherPerson: true,
      folderLabel: "app",
      display: { hidden: true },
    });
    expect(asks.shown[0]?.grantIssuedAt).toBe(1_800_000_000_000);
  });

  it("asks for a message that waited in the queue, by when its turn took it", async () => {
    const { exec, by, asks, clock } = await setUp();
    const waitedMs = 30 * 60_000;
    clock.now += waitedMs + 60_000;
    expect(await exec({ ...by("r1"), command: "pwd" })).toEqual([
      { kind: "refused", why: "no-grant" },
    ]);
    expect(asks.shown).toHaveLength(0);
    expect((await exec({ ...by("r2", { waitedMs }), command: "pwd" })).at(-1)).toMatchObject({
      kind: "exit",
      code: 0,
    });
    expect(asks.shown).toHaveLength(1);
  });

  it("answers no for a grant that isn't one", async () => {
    const { exec, by } = await setUp();
    expect(
      await exec({
        ...by("r1", { grant: { grant: null } as unknown as SignedTurnGrant }),
        command: "ls",
      }),
    ).toEqual([{ kind: "refused", why: "no-grant" }]);
  });

  it("shows nothing for a request taken back or stopped while its path was looked at", async () => {
    const { gate, by, asks, limits, log } = await setUp();
    const events: Array<DeviceExecEvent> = [];
    const cancelled = gate.exec({ ...by("r1"), command: "ls" }, (event) => events.push(event));
    gate.cancel("r1");
    await cancelled;
    const listing = gate.list({ ...by("r2"), path: ".", limit: 10 });
    gate.stopAll("away");
    expect(await listing).toEqual({ kind: "refused", why: "away" });
    expect(events).toEqual([]);
    expect(asks.shown).toHaveLength(0);
    expect(limits.waiting()).toBe(0);
    expect(limits.paused()).toBe(false);
    expect(log.map((entry) => entry.answer)).toEqual(["withdrawn", "away"]);
  });

  it("answers the same for a path that is there and one that isn't once asks are full", async () => {
    const { gate, by, asks, limits } = await setUp();
    asks.answer(() => new Promise(() => undefined));
    for (let index = 0; index < ASKS_WAITING_PER_THREAD; index += 1)
      void gate.exec({ ...by(`held${index}`), command: "ls" }, () => undefined);
    await shownAsks(asks, ASKS_WAITING_PER_THREAD);
    const there = await gate.read({ ...by("there"), path: "README.md", maxBytes: 10 });
    const missing = await gate.read({ ...by("missing"), path: "nope.md", maxBytes: 10 });
    expect(there).toEqual({ kind: "refused", why: "too-many-requests" });
    expect(missing).toEqual(there);
    gate.stopAll("away");
    // With room, a path refused is answered for what it is, and takes one of the server's
    // requests in the window; enough of them and it is refused before the path is looked at.
    await new Promise((later) => setTimeout(later, 20));
    expect(limits.waiting()).toBe(0);
    expect(await gate.read({ ...by("p0"), path: "nope.md", maxBytes: 10 })).toEqual({
      kind: "refused",
      why: "not-a-file",
    });
    for (let index = 1 + ASKS_WAITING_PER_THREAD; index < ASKS_PER_WINDOW; index += 1)
      await gate.read({ ...by(`p${index}`), path: "nope.md", maxBytes: 10 });
    expect(await gate.read({ ...by("over"), path: "README.md", maxBytes: 10 })).toEqual({
      kind: "refused",
      why: "too-many-requests",
    });
    expect(limits.paused()).toBe(false);
  });

  it("logs only so many requests refused before any ask, and cuts the server's words short", async () => {
    const clock = { at: 0 };
    const { exec, by, log } = await setUp({ elapsed: () => clock.at });
    const long = "x".repeat(4000);
    for (let index = 0; index < 200; index += 1)
      await exec({ ...by(`r${index}`, { actor: { id: "eve", name: "Eve" } }), command: long });
    expect(log).toHaveLength(UNASKED_LOGGED_PER_WINDOW);
    expect(log[0]?.what).toHaveLength(UNASKED_WHAT_MOST + 1);
    expect(log[0]?.answer).toBe("not-for-this-person");
    clock.at += UNASKED_LOG_WINDOW_MS + 1;
    await exec({ ...by("later", { actor: { id: "eve", name: "Eve" } }), command: "ls" });
    expect(log.at(-2)?.what).toBe(
      `${200 - UNASKED_LOGGED_PER_WINDOW} more requests refused before any ask were not logged.`,
    );
    expect(log.at(-1)?.what).toBe("ls");
  });

  it("runs nothing when what was checked before the ask changed during it", async () => {
    const changes: Array<[string, (set: Awaited<ReturnType<typeof setUp>>) => void]> = [
      ["no-grant", ({ grants }) => grants.withdraw({ thread: "t1" })],
      ["outside-folders", ({ state }) => (state.lent = false)],
      ["read-only", ({ state }) => (state.capabilities = ["read"])],
      ["away", ({ state }) => (state.present = false)],
    ];
    for (const [why, change] of changes) {
      const set = await setUp();
      set.asks.answer(async (request) => {
        change(set);
        return { allowed: true, hash: request.hash };
      });
      const events = await set.exec({ ...set.by("r1"), command: "echo ran" });
      expect(events).toEqual([{ kind: "asked" }, { kind: "refused", why }]);
      expect(set.log.map((entry) => entry.answer)).toEqual([why]);
    }
    const set = await setUp();
    set.asks.answer(async (request) => {
      set.state.present = false;
      return { allowed: true, hash: request.hash };
    });
    expect(await set.gate.read({ ...set.by("r2"), path: "README.md", maxBytes: 10 })).toEqual({
      kind: "refused",
      why: "away",
    });
    expect(set.log.map((entry) => entry.answer)).toEqual(["away"]);
  });

  it("counts a window that throws as a refusal, and frees its place", async () => {
    const { exec, by, limits } = await setUp({
      ask: () => {
        throw new Error("no window");
      },
    });
    expect((await exec({ ...by("r1"), command: "ls" })).at(-1)).toEqual({
      kind: "refused",
      why: "not-allowed-by-person",
    });
    expect(limits.waiting()).toBe(0);
  });

  it("takes a joined request back only when every caller has left", async () => {
    const { gate, by, asks } = await setUp();
    asks.answer(() => new Promise(() => undefined));
    const first = new AbortController();
    const second = new AbortController();
    const one = gate.exec({ ...by("r1"), command: "ls" }, () => undefined, first.signal);
    await shownAsks(asks, 1);
    const two = gate.exec({ ...by("r1"), command: "ls" }, () => undefined, second.signal);
    first.abort();
    await new Promise((later) => setTimeout(later, 20));
    expect(asks.withdrawn).toHaveLength(0);
    second.abort();
    await Promise.all([one, two]);
    expect(asks.withdrawn).toHaveLength(1);
    // A read whose only caller leaves is taken back too.
    const leaving = new AbortController();
    const reading = gate.read({ ...by("r2"), path: "README.md", maxBytes: 10 }, leaving.signal);
    await shownAsks(asks, 2);
    leaving.abort();
    expect(await reading).toEqual({ kind: "refused", why: "not-answered" });
  });

  it("refuses reads and listings where nothing may be read, and binds the ask to its id", async () => {
    const { gate, by, asks, state } = await setUp();
    state.capabilities = [];
    expect(await gate.list({ ...by("r1"), path: ".", limit: 10 })).toEqual({
      kind: "refused",
      why: "read-only",
    });
    state.capabilities = ["read"];
    await gate.list({ ...by("r2"), path: "src", limit: 10 });
    expect(asks.shown[0]?.approval.requestId).toBe("r2");
    expect(asks.shown[0]?.approval.target).toBe(join(app, "src"));
  });

  it("reads no more than the size the person was shown", async () => {
    const { gate, by, asks } = await setUp();
    asks.answer(async (request) => {
      await fs.appendFile(join(app, "README.md"), " and more");
      return { allowed: true, hash: request.hash };
    });
    const read = await gate.read({ ...by("r1"), path: "README.md", maxBytes: 100 });
    expect(asks.shown[0]?.size).toBe(5);
    expect(read).toMatchObject({ kind: "read", truncated: true });
    expect(read.kind === "read" && Buffer.from(read.data, "base64").toString()).toBe("hello");
  });

  it("frees the place a request took when its path is refused, or its listener throws", async () => {
    const { gate, by, limits } = await setUp();
    expect(await gate.read({ ...by("r1"), path: "nope.md", maxBytes: 10 })).toEqual({
      kind: "refused",
      why: "not-a-file",
    });
    expect(await gate.list({ ...by("r2"), path: "nope", limit: 10 })).toMatchObject({
      kind: "refused",
    });
    await gate.exec({ ...by("r3"), command: "ls", cwd: "nope" }, () => undefined);
    expect(limits.waiting()).toBe(0);
    await expect(
      gate.exec({ ...by("r4"), command: "ls" }, (event) => {
        if (event.kind === "asked") throw new Error("listener");
      }),
    ).rejects.toThrow("listener");
    expect(limits.waiting()).toBe(0);
  });

  it("runs nothing when the lent folder was replaced in place during the ask", async () => {
    const set = await setUp();
    const { folder } = set;
    let replaced = false;
    const gate = makeDeviceGate({
      origin: ORIGIN,
      workspace: WORKSPACE,
      personId: "ada",
      folders: () =>
        new Map([[FOLDER_ID, replaced ? { ...folder, inode: folder.inode + 1 } : folder]]),
      capabilities: () => ["read", "exec"],
      present: () => true,
      grants: set.grants,
      limits: set.limits,
      ask: async (request) => {
        replaced = true;
        return { allowed: true, hash: request.hash };
      },
      environment: () => ({ env: {}, secrets: [] }),
      log: async () => undefined,
      now: () => set.clock.now,
    });
    const events: Array<DeviceExecEvent> = [];
    await gate.exec({ ...set.by("r1"), command: "echo ran" }, (event) => events.push(event));
    expect(events.at(-1)).toEqual({ kind: "refused", why: "outside-folders" });
  });

  it("reads an empty file as empty, even if it was written to during the ask", async () => {
    const { gate, by, asks } = await setUp();
    await fs.writeFile(join(app, "empty.txt"), "");
    asks.answer(async (request) => {
      await fs.writeFile(join(app, "empty.txt"), "S");
      return { allowed: true, hash: request.hash };
    });
    expect(await gate.read({ ...by("r1"), path: "empty.txt", maxBytes: 10 })).toEqual({
      kind: "read",
      allowed: "once",
      data: "",
      truncated: true,
    });
  });

  it("keeps the first reason everything was stopped for", async () => {
    const { gate, by, asks } = await setUp();
    asks.answer(() => new Promise(() => undefined));
    const reading = gate.read({ ...by("r1"), path: "README.md", maxBytes: 10 });
    await shownAsks(asks, 1);
    gate.stopAll("paused");
    gate.stopAll("away");
    expect(await reading).toEqual({ kind: "refused", why: "paused" });
    await gate.idle();
  });
});

/** What the person allowed beforehand: the folder, until `end`. */
const allowedBeforehand = () => {
  const ended = new AbortController();
  const asked: Array<unknown> = [];
  const state = { allowed: true, released: 0 };
  return {
    asked,
    state,
    end: () => ended.abort(),
    allow: async (...folder: ReadonlyArray<unknown>) => {
      asked.push(folder);
      return state.allowed
        ? { ended: ended.signal, release: () => void (state.released += 1) }
        : undefined;
    },
  };
};

const personAway = async (more: Partial<DeviceGateOptions> = {}) => {
  const beforehand = allowedBeforehand();
  const gate = await setUp({ beforehand, ...more });
  gate.state.present = false;
  const by = (requestId: string, over: Partial<ExecPayload> = {}) => {
    const { grant: _, ...rest } = gate.by(requestId);
    return { ...rest, standing: true, ...over };
  };
  return { ...gate, by, beforehand };
};

type Away = Awaited<ReturnType<typeof personAway>>;

const running = async (w: Away, command = "echo on; exec sleep 60") => {
  const events: Array<DeviceExecEvent> = [];
  const over = w.gate.exec({ ...w.by("r1"), command }, (event) => events.push(event));
  await vi.waitFor(() =>
    expect(events).toContainEqual({ kind: "started", standing: true, allowed: "beforehand" }),
  );
  return { events, over };
};

describe.skipIf(process.platform === "win32")("a folder allowed beforehand", () => {
  it("runs a command with nobody there and no grant, asks nobody, and says so", async () => {
    const { exec, by, asks, log, beforehand, folder } = await personAway();
    const events = await exec({ ...by("r1"), command: "pwd" });
    expect(events[0]).toEqual({ kind: "started", standing: true, allowed: "beforehand" });
    expect(outputOf(events).trim()).toBe(folder.path);
    expect(asks.shown).toEqual([]);
    expect(beforehand.asked).toEqual([
      [WORKSPACE, { id: FOLDER_ID, path: folder.path }, { id: "t1" }],
    ]);
    expect(beforehand.state.released).toBe(1);
    expect(log).toMatchObject([{ answer: "allowed", standing: true, exitCode: 0 }]);
  });

  it("runs only so many commands at once, and another once one is over", async () => {
    const { gate, by, beforehand } = await personAway();
    const sleeps = Array.from({ length: RUNNING_UNASKED_MOST }, (_, index) => {
      const events: Array<DeviceExecEvent> = [];
      const command = "exec sleep 60";
      const over = gate.exec({ ...by(`s${index}`), command }, (event) => events.push(event));
      return { events, over };
    });
    await vi.waitFor(() =>
      expect(sleeps.every(({ events }) => events[0]?.kind === "started")).toBe(true),
    );
    const next: Array<DeviceExecEvent> = [];
    await gate.exec({ ...by("r1"), command: "pwd" }, (event) => next.push(event));
    expect(next).toEqual([{ kind: "refused", why: "too-many-requests" }]);
    expect(beforehand.state.released).toBe(1);
    expect(await gate.list({ ...by("r2"), path: "", limit: 9 })).toMatchObject({ kind: "listed" });
    gate.cancel("s0");
    await sleeps[0]!.over;
    const last: Array<DeviceExecEvent> = [];
    await gate.exec({ ...by("r3"), command: "pwd" }, (event) => last.push(event));
    expect(last[0]?.kind).toBe("started");
    gate.stopAll("paused");
    await gate.idle();
  });

  it("reads and lists there the same way", async () => {
    const { gate, by, log } = await personAway();
    expect(await gate.read({ ...by("r1"), path: "README.md", maxBytes: 99 })).toMatchObject({
      kind: "read",
      standing: true,
    });
    expect(await gate.list({ ...by("r2"), path: "", limit: 9 })).toMatchObject({
      kind: "listed",
      standing: true,
    });
    expect(log.map(({ standing }) => standing)).toEqual([true, true]);
  });

  const nobody = "nobody-there" as const;
  it.each([
    [
      "the person allowed nothing",
      nobody,
      {},
      (w: Away): void => {
        w.beforehand.state.allowed = false;
      },
    ],
    ["the server doesn't say the thread may", nobody, { standing: false }, () => {}],
    [
      "it is for someone else",
      "not-for-this-person",
      { actor: { id: "bo", name: "Bo" } },
      () => {},
    ],
    [
      "the machine sleeps, or lending is off",
      "away",
      {},
      (w: Away): void => {
        w.state.awake = false;
      },
    ],
    ["lending is paused", "paused", {}, (w: Away) => w.limits.pause()],
    [
      "it is lent for reading",
      "read-only",
      {},
      (w: Away): void => {
        w.state.capabilities = ["read"];
      },
    ],
    [
      "the folder isn't lent now",
      nobody,
      {},
      (w: Away): void => {
        w.state.lent = false;
      },
    ],
    ["another folder is named", nobody, { folderId: "f-aaaaaaaaaaaaaaaa" }, () => {}],
    ["it works outside the folder", "outside-folders", { cwd: "../.." }, () => {}],
    ["the command is too long", "too-large", { command: "x".repeat(9000) }, () => {}],
  ] as const)("runs nothing when %s", async (_, why, over, arrange) => {
    const w = await personAway();
    arrange(w);
    const events = await w.exec({ ...w.by("r1"), command: "touch ran", ...over });
    expect(events).toEqual([{ kind: "refused", why }]);
    expect(w.asks.shown).toEqual([]);
    await expect(fs.stat(join(app, "ran"))).rejects.toThrow();
  });

  it("runs nothing when what was allowed can't be read", async () => {
    const w = await personAway({
      beforehand: { allow: () => Promise.reject(new Error("unreadable")) },
    });
    expect(await w.exec({ ...w.by("r1"), command: "pwd" })).toEqual([
      { kind: "refused", why: "nobody-there" },
    ]);
  });

  it("runs where someone else wrote in the thread too", async () => {
    const { exec, by, asks } = await personAway();
    const events = await exec({ ...by("r1", { othersWrote: true }), command: "true" });
    expect(events[0]).toEqual({ kind: "started", standing: true, allowed: "beforehand" });
    expect(asks.shown).toEqual([]);
  });

  it("runs nothing where nothing keeps such permissions and nobody is there", async () => {
    const plain = await setUp();
    plain.state.present = false;
    const { grant: _, ...by } = plain.by("r1");
    expect(await plain.exec({ ...by, standing: true, command: "pwd" })).toEqual([
      { kind: "refused", why: "nobody-there" },
    ]);
  });

  it("keeps credentials out of reach", async () => {
    const { gate, by } = await personAway();
    expect(await gate.read({ ...by("r1"), path: ".env", maxBytes: 99 })).toEqual({
      kind: "refused",
      why: "credential-path",
    });
  });

  it("doesn't count towards how much a server may ask, and a request that is asked about does", async () => {
    const { exec, by, beforehand, state } = await personAway();
    const run = (id: string) => exec({ ...by(id), command: "true" });
    for (let index = 0; index <= ASKS_PER_WINDOW; index += 1)
      expect((await run(`r${index}`)).at(-1)).toMatchObject({ kind: "exit", code: 0 });
    beforehand.state.allowed = false;
    state.present = true;
    for (let index = 0; index < ASKS_PER_WINDOW; index += 1) await run(`asked${index}`);
    expect(await run("one-more")).toEqual([{ kind: "refused", why: "too-many-requests" }]);
  });

  it("asks the person who is there with no grant, or one out of time, where they allowed nothing", async () => {
    const w = await personAway();
    w.beforehand.state.allowed = false;
    w.state.present = true;
    const over = { othersWrote: true };
    expect(await w.exec({ ...w.by("r1", over), command: "true" })).toContainEqual({
      kind: "started",
      allowed: "once",
    });
    w.clock.now += 60 * 60_000;
    await w.exec({ ...w.by("r2", over), grant: w.grant, command: "true" });
    expect(w.asks.shown).toMatchObject([
      { grantIssuedAt: 0, othersWrote: true },
      { grantIssuedAt: 0, othersWrote: true },
    ]);
  });

  it("never lets an app be used", async () => {
    const { gate, by, grant } = await personAway();
    const used = await gate.app({
      ...by("r1"),
      grant,
      appId: "a-0123456789abcdef",
      action: { kind: "open" },
    });
    expect(used).toMatchObject({ kind: "refused" });
  });

  it("asks the person who is there, with their grant, where they allowed nothing", async () => {
    const w = await personAway();
    w.beforehand.state.allowed = false;
    w.state.present = true;
    const events = await w.exec({ ...w.by("r1"), grant: w.grant, command: "true" });
    expect(w.asks.shown).toHaveLength(1);
    expect(events).toContainEqual({ kind: "started", allowed: "once" });
    expect(w.log).toMatchObject([{ answer: "allowed" }]);
    expect(w.log[0]).not.toHaveProperty("standing");
  });

  it("starts nothing once the permission ended while the folder was looked at", async () => {
    const w = await personAway();
    const events = await w.exec({
      ...w.by("r1"),
      command: "touch ran",
      get cwd() {
        w.beforehand.end();
        return "src";
      },
    });
    expect(events).toEqual([{ kind: "refused", why: "nobody-there" }]);
  });

  it.each([
    ["the permission ends", (w: Away) => w.beforehand.end()],
    ["lending stops or the machine sleeps", (w: Away) => w.gate.stopAll("away")],
    ["it is paused", (w: Away) => w.gate.stopAll("paused")],
    ["the server takes it back", (w: Away) => w.gate.cancel("r1")],
  ] as const)("stops a running command when %s", async (_, stop) => {
    const w = await personAway();
    const { events, over } = await running(w);
    stop(w);
    await over;
    expect(events.at(-1)).toMatchObject({ kind: "exit", signal: "SIGTERM" });
  });

  it.each([
    ["is only idle, with the app they said yes to", true, "seen"],
    ["locks the machine, without that app", false, "refused"],
  ] as const)("runs on when the person %s", async (_, unlocked, step) => {
    const at = { unlocked: true };
    const numbers = "a-0123456789abcdef";
    const over = new AbortController();
    const w = await personAway({
      unlocked: () => at.unlocked,
      apps: {
        lent: () => new Map([[numbers, { label: "Numbers", identity: "com.apple.iWork.Numbers" }]]),
        host: {
          open: async () => ({
            act: async () => ({ kind: "seen", title: "Budget", text: "" }),
            end: () => over.abort("ended"),
            over: over.signal,
          }),
        },
      },
    });
    w.state.present = true;
    const { requestId: _id, thread, actor } = w.by("a");
    const use = (id: string, kind: "look" | "open") =>
      w.gate.app({
        requestId: id,
        thread,
        actor,
        grant: w.grant,
        appId: numbers,
        action: kind === "open" ? { kind, task: { apps: [numbers] } } : { kind },
      });
    expect(await use("a1", "open")).toMatchObject({ kind: "seen" });
    const { events, over: ran } = await running(w, "sleep 0.3; echo through");
    w.state.present = false;
    at.unlocked = unlocked;
    w.gate.stepAway({ appsGoOn: unlocked });
    expect(await use("a2", "look")).toMatchObject({ kind: step });
    expect(over.signal.aborted).toBe(!unlocked);
    await ran;
    expect(outputOf(events)).toBe("through\n");
  });

  it("lets it run on when the person leaves, and ends what they were asked", async () => {
    const w = await personAway();
    w.state.present = true;
    w.asks.answer(() => new Promise(() => {}));
    const { events, over } = await running(w, "sleep 0.3; echo through");
    const asked = w.exec({ ...w.by("r2"), standing: false, grant: w.grant, command: "true" });
    await shownAsks(w.asks, 1);
    w.state.present = false;
    w.gate.stepAway({ appsGoOn: true });
    expect(await asked).toEqual([{ kind: "asked" }, { kind: "refused", why: "away" }]);
    await over;
    expect(outputOf(events)).toBe("through\n");
    expect(events.at(-1)).toMatchObject({ kind: "exit", code: 0 });
  });
});

describe("whether the person is asked", () => {
  it("is told only where the app asks them, and how it came to be allowed", async () => {
    const asked: Array<boolean> = [];
    let asks = true;
    const set = await setUp({
      ask: async (request, _withdrawn, asking) => {
        if (!asks) return { allowed: true, hash: request.hash, as: "beforehand" };
        asking();
        asked.push(await set.gate.asked(request.approval.requestId));
        return { allowed: true, hash: request.hash, as: "hour" };
      },
    });
    const run = async (id: string) => {
      const told = set.gate.asked(id);
      const events = await set.exec({ ...set.by(id), command: "echo ran" });
      return { told: await told, started: events.find(({ kind }) => kind === "started") };
    };
    expect(await run("r1")).toEqual({ told: true, started: { kind: "started", allowed: "hour" } });
    expect(asked).toEqual([true]);
    expect(await set.gate.asked("r1")).toBe(false);
    asks = false;
    expect(await run("r2")).toEqual({
      told: false,
      started: { kind: "started", allowed: "beforehand" },
    });
  });

  it("isn't told of an ask that comes up only once the request was taken back", async () => {
    let late: (() => void) | undefined;
    const set = await setUp({
      ask: (_request, _withdrawn, asking) => {
        late = asking;
        return new Promise(() => {});
      },
    });
    const events = set.exec({ ...set.by("r1"), command: "echo ran" });
    await vi.waitFor(() => expect(late).toBeDefined());
    set.gate.stepAway({ appsGoOn: true });
    expect((await events).at(-1)).toMatchObject({ kind: "refused" });
    late!();
    expect(await set.gate.asked("r1")).toBe(false);
  });
});

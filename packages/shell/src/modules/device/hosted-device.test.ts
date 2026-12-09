import { createHmac } from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { browser, fakeServer } from "./hosted-fake.ts";
import {
  type DeviceSecrets,
  type HostedDevice,
  type HostedDeviceOptions,
  makeHostedDevice,
} from "./hosted-device.ts";
import { type DeviceLogEntry, openDeviceLog } from "./log.ts";
import { readDeviceSettings, writeDeviceSettings } from "./settings.ts";

let fake: ReturnType<typeof fakeServer>;
let origin: string;
let base: string;
let dataDir: string;
let project: string;
let clock = 0;
const devices: Array<HostedDevice> = [];
/** Every connection a device dialled. */
const dials: Array<string> = [];

/** Secrets as the app's vault keeps them: without a real keyring, nothing is kept. */
const secretsIn = (store: Map<string, string>, strong = true): DeviceSecrets => ({
  strong: async () => strong,
  get: async (name) => (strong ? store.get(name) : undefined),
  set: async (name, value) => {
    if (!strong) throw new Error("No keyring: nothing is kept.");
    store.set(name, value);
  },
  remove: async (name) => {
    store.delete(name);
  },
});

const setUp = async (
  more: Partial<HostedDeviceOptions> = {},
  store = new Map<string, string>(),
) => {
  const confirmed: Array<string> = [];
  const changes = new Set<() => void>();
  const present = { now: true, listeners: new Set<() => void>() };
  const device = await makeHostedDevice({
    dataDir,
    secrets: secretsIn(store),
    fetch,
    openBrowser: browser,
    confirmServer: async (server) => {
      confirmed.push(`${server.origin} ${server.name}`);
      return true;
    },
    ask: () => new Promise(() => undefined),
    presence: {
      present: () => present.now,
      known: () => true,
      onChange: (changed) => {
        present.listeners.add(changed);
        return () => present.listeners.delete(changed);
      },
    },
    bounds: { home: join(base, "home"), ownFolders: [dataDir], agentHomes: [] },
    environment: () => ({ env: {}, secrets: [] }),
    machineName: "Ada's laptop",
    platform: "linux",
    now: () => clock,
    elapsed: () => clock,
    // The dial never opens: these tests are about what the person decided, not the connection.
    connect: (url) => {
      dials.push(url.href);
      return Effect.never;
    },
    ...more,
    changed: () => {
      more.changed?.();
      for (const changed of changes) changed();
    },
  });
  devices.push(device);
  // Restore lists workspaces in the background. Wait for its state notification, rather than
  // guessing how many timer ticks the token exchange, keychain and HTTP request will take.
  const waitFor = (done: () => boolean) =>
    new Promise<void>((resolve) => {
      const changed = () => {
        if (!done()) return;
        changes.delete(changed);
        resolve();
      };
      changes.add(changed);
      changed();
    });
  return { device, store, confirmed, present, waitFor };
};

beforeEach(async () => {
  fake = fakeServer();
  origin = await fake.start();
  clock = 1_000_000;
  dials.length = 0;
  base = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "gram-hosted-device-")));
  dataDir = join(base, "data");
  project = join(base, "code", "app");
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(join(base, "home"), { recursive: true });
  await fs.mkdir(project, { recursive: true });
});
afterEach(async () => {
  for (const device of devices.splice(0)) await device.close();
  fake.server.closeAllConnections();
  fake.server.close();
  await fs.rm(base, { recursive: true, force: true });
});

describe("this machine as a personal device", () => {
  it("moves a thread only to a workspace the server listed, named as this machine", async () => {
    const { device } = await setUp();
    const bundle = { format: 1 };
    expect(await device.moveThread(origin, "w1", bundle)).toMatchObject({ ok: false });
    expect(await device.signIn(origin)).toEqual({ ok: true });
    expect(await device.moveThread(origin, "w-other", bundle)).toMatchObject({ ok: false });
    expect(fake.state.imported).toEqual([]);
    expect(await device.moveThread(origin, "w1", bundle)).toMatchObject({
      ok: true,
      threadId: "t-moved",
    });
    expect(fake.state.imported).toEqual([{ workspaceId: "w1", bundle, from: "Ada's laptop" }]);
  });

  it("sends no thread to a server this computer is paused for", async () => {
    const first = await setUp();
    expect(await first.device.signIn(origin)).toEqual({ ok: true });
    await first.device.close();
    const file = join(dataDir, "device-settings.json");
    const key = settingsKey(first.store);
    const read = await readDeviceSettings(file, key);
    if (!read.ok) throw new Error("unreadable");
    await writeDeviceSettings(file, key, {
      ...read.settings,
      servers: read.settings.servers.map((server) => ({ ...server, paused: true })),
    });
    const second = await setUp({}, first.store);
    await second.waitFor(() => (second.device.state().servers[0]?.workspaces.length ?? 0) > 0);
    expect(await second.device.moveThread(origin, "w1", { format: 1 })).toMatchObject({
      ok: false,
    });
    expect(fake.state.imported).toEqual([]);
  });

  it("sends work only to a workspace the server listed, and stops it even while paused", async () => {
    const first = await setUp();
    const work = { repositories: ["example/app"], text: "Fix the flaky test", clientKey: "k-1" };
    expect(await first.device.sendWork(origin, "w1", work)).toMatchObject({ ok: false });
    expect(await first.device.signIn(origin)).toEqual({ ok: true });
    expect(first.device.state().servers[0]?.runsWork).toBe(true);
    expect(await first.device.sendWork(origin, "w-other", work)).toMatchObject({ ok: false });
    expect(await first.device.checkWork(origin, "w1", ["example/app", "other/x"])).toEqual({
      ok: true,
      reach: {
        connected: true,
        items: [
          { repository: "example/app", reach: "yes" },
          { repository: "other/x", reach: "no", reason: "The GitHub App doesn't reach it." },
        ],
        model: { agent: "claude", model: "example-model" },
      },
    });
    expect(fake.state.started).toEqual([]);
    expect(await first.device.sendWork(origin, "w1", work)).toMatchObject({
      ok: true,
      threadId: "t-sent-1",
    });
    await first.device.close();

    // Paused for that server: nothing more is sent, but what was sent can still be stopped.
    const file = join(dataDir, "device-settings.json");
    const key = settingsKey(first.store);
    const read = await readDeviceSettings(file, key);
    if (!read.ok) throw new Error("unreadable");
    await writeDeviceSettings(file, key, {
      ...read.settings,
      servers: read.settings.servers.map((server) => ({ ...server, paused: true })),
    });
    const second = await setUp({}, first.store);
    await second.waitFor(() => (second.device.state().servers[0]?.workspaces.length ?? 0) > 0);
    expect(await second.device.sendWork(origin, "w1", { ...work, clientKey: "k-2" })).toMatchObject(
      { ok: false },
    );
    expect(await second.device.waitWork(origin, "w1", "t-sent-1", {})).toMatchObject({
      ok: false,
    });
    expect(fake.state.started.length).toBe(1);
    expect(await second.device.stopWork(origin, "w1", "t-sent-1")).toEqual({ ok: true });
    expect(fake.state.stopped).toEqual([{ workspaceId: "w1", threadId: "t-sent-1" }]);
  });

  it("starts the person's own machine there only in a listed workspace, and never while paused", async () => {
    const first = await setUp();
    expect(await first.device.machineWork(origin, "w1", "start")).toMatchObject({ ok: false });
    expect(await first.device.signIn(origin)).toEqual({ ok: true });
    expect(await first.device.machineWork(origin, "w-other", "start")).toMatchObject({
      ok: false,
    });
    expect(fake.state.machineStarts).toEqual([]);
    expect(await first.device.machineWork(origin, "w1", "get")).toEqual({
      ok: true,
      machine: { phase: "none", starting: false },
    });
    expect(await first.device.machineWork(origin, "w1", "start")).toEqual({
      ok: true,
      machine: { phase: "none", starting: true },
    });
    expect(fake.state.machineStarts).toEqual([{ workspaceId: "w1" }]);
    expect(await first.device.machineWork(origin, "w1", "get")).toMatchObject({
      machine: { phase: "starting", starting: true },
    });
    expect(await first.device.machineWork(origin, "w1", "get")).toMatchObject({
      machine: { phase: "running", starting: false },
    });
    await first.device.close();

    const file = join(dataDir, "device-settings.json");
    const key = settingsKey(first.store);
    const read = await readDeviceSettings(file, key);
    if (!read.ok) throw new Error("unreadable");
    await writeDeviceSettings(file, key, {
      ...read.settings,
      servers: read.settings.servers.map((server) => ({ ...server, paused: true })),
    });
    const second = await setUp({}, first.store);
    await second.waitFor(() => (second.device.state().servers[0]?.workspaces.length ?? 0) > 0);
    expect(await second.device.machineWork(origin, "w1", "start")).toMatchObject({ ok: false });
    expect(fake.state.machineStarts.length).toBe(1);
  });

  it("says a server that starts no machine from here doesn't, without asking it", async () => {
    fake.state.startsMachines = false;
    const { device } = await setUp();
    expect(await device.signIn(origin)).toEqual({ ok: true });
    expect(await device.machineWork(origin, "w1", "start")).toEqual({
      ok: true,
      machine: "unoffered",
    });
    expect(fake.state.machineStarts).toEqual([]);
  });

  it("signs in once the person accepts the server, registers, and lists its workspaces", async () => {
    const { device, store, confirmed } = await setUp();
    expect(await device.signIn(origin)).toEqual({ ok: true });
    expect(confirmed).toEqual([`${origin} Example`]);
    expect(fake.state.names).toEqual(["Ada's laptop"]);
    expect(fake.state.registeredKey).toBeDefined();
    expect([...store.keys()].toSorted()).toEqual([
      "device-files",
      `device-key ${origin}`,
      `device-sign-in ${origin}`,
    ]);
    expect(device.state()).toEqual({
      servers: [
        {
          origin,
          name: "Example",
          signedIn: true,
          paused: false,
          takesThreads: true,
          givesThreads: true,
          runsWork: true,
          takesAsks: false,
          sidebar: true,
          panes: false,
          listed: [{ id: "w1", name: "Platform" }],
          workspaces: [
            {
              id: "w1",
              name: "Platform",
              organisation: "Example",
              policy: "on",
              lending: "off",
              readOnly: false,
              folders: [],
              connected: false,
            },
          ],
        },
      ],
    });
    expect(await device.signIn(origin)).toMatchObject({ ok: false });
  });

  it("keeps a sign-in that allows sending work without lending this machine", async () => {
    fake.state.lendsDevices = false;
    const first = await setUp();
    expect(await first.device.signIn(origin)).toEqual({ ok: true });
    expect(fake.state.registeredKey).toBeUndefined();
    await first.device.close();

    const second = await setUp({}, first.store);
    await second.waitFor(() => (second.device.state().servers[0]?.workspaces.length ?? 0) > 0);
    expect(second.device.state().servers[0]).toMatchObject({
      signedIn: true,
      workspaces: [{ id: "w1", policy: "off" }],
    });
    expect(
      await second.device.sendWork(origin, "w1", {
        repositories: ["example/app"],
        text: "Read the README",
        clientKey: "verify-scoped-sign-in",
      }),
    ).toMatchObject({ ok: true, threadId: "t-sent-1" });
    expect(dials).toEqual([]);
  });

  it("signs in to nothing the person didn't accept", async () => {
    const { device, store } = await setUp({ confirmServer: async () => false });
    expect(await device.signIn(origin)).toEqual({ ok: false, why: "Not signed in." });
    expect(device.state().servers).toEqual([]);
    expect(store.has(`device-sign-in ${origin}`)).toBe(false);
    expect(fake.state.registeredKey).toBeUndefined();
  });

  it("lends only folders that may be lent, and keeps them for a resume after a restart", async () => {
    const first = await setUp();
    await first.device.signIn(origin);
    expect(
      await first.device.lend(origin, "w1", {
        folders: [{ path: join(base, "home"), label: "home" }],
        readOnly: false,
      }),
    ).toMatchObject({ ok: false });
    expect(
      await first.device.lend(origin, "nope", {
        folders: [{ path: project, label: "app" }],
        readOnly: false,
      }),
    ).toMatchObject({ ok: false });
    expect(
      await first.device.lend(origin, "w1", {
        folders: [{ path: project, label: "app" }],
        readOnly: false,
      }),
    ).toEqual({ ok: true });
    expect(first.device.state().servers[0]?.workspaces[0]).toMatchObject({
      lending: "on",
      folders: [{ label: "app", path: project }],
    });
    await first.device.close();

    // Started again with the same keychain: offered to resume, never on by itself.
    const { promise: listing, resolve: asked } = Promise.withResolvers<void>();
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const again = await setUp(
      {
        fetch: async (url, init) => {
          if (url.endsWith("/api/workspaces")) {
            asked();
            await held;
          }
          return fetch(url, init);
        },
      },
      first.store,
    );
    try {
      await listing;
      expect(again.device.state().servers[0]?.workspaces).toEqual([]);
      expect(await again.device.resume(origin, "w1")).toMatchObject({ ok: false });
      const restored = again.waitFor(
        () => (again.device.state().servers[0]?.workspaces.length ?? 0) > 0,
      );
      release();
      await restored;
    } finally {
      release();
    }
    expect(again.device.state().servers[0]?.workspaces[0]).toMatchObject({
      lending: "resume",
      folders: [{ label: "app", path: project }],
    });
    expect(await again.device.resume(origin, "w1")).toEqual({ ok: true });
    expect(again.device.state().servers[0]?.workspaces[0]?.lending).toBe("on");
    await again.device.stop(origin, "w1");
    expect(again.device.state().servers[0]?.workspaces[0]).toMatchObject({
      lending: "off",
      folders: [],
    });
  });

  it("won't resume a folder that was swapped for another while the app was closed", async () => {
    const first = await setUp();
    await first.device.signIn(origin);
    await first.device.lend(origin, "w1", {
      folders: [{ path: project, label: "app" }],
      readOnly: false,
    });
    await first.device.close();
    await fs.rename(project, `${project}-old`);
    await fs.mkdir(project);
    const again = await setUp({}, first.store);
    await again.waitFor(() => (again.device.state().servers[0]?.workspaces.length ?? 0) > 0);
    expect(await again.device.resume(origin, "w1")).toMatchObject({ ok: false });
    expect(again.device.state().servers[0]?.workspaces[0]?.lending).toBe("resume");
  });

  it("offers no lending without a real keyring, and none from settings that were edited", async () => {
    const weak = await makeHostedDevice({
      ...(await optionsFor()),
      secrets: secretsIn(new Map(), false),
    });
    devices.push(weak);
    expect(weak.state().unavailable).toBe("no-keyring");
    // Signed in for the session, and nothing kept: the vault would refuse it.
    expect(await weak.signIn(origin)).toEqual({ ok: true });
    expect(weak.state().servers[0]?.signedIn).toBe(true);

    const first = await setUp();
    await first.device.signIn(origin);
    await first.device.lend(origin, "w1", {
      folders: [{ path: project, label: "app" }],
      readOnly: false,
    });
    await first.device.close();
    const file = join(dataDir, "device-settings.json");
    const text = await fs.readFile(file, "utf8");
    await fs.writeFile(file, text.replace("app", "ap2"));
    const edited = await setUp({}, first.store);
    expect(edited.device.state().unavailable).toBe("settings-edited");
    expect(edited.device.state().servers).toEqual([]);
    expect(
      await edited.device.lend(origin, "w1", {
        folders: [{ path: project, label: "app" }],
        readOnly: false,
      }),
    ).toMatchObject({ ok: false });
  });

  it("marks a sign-in's worker machines for that sign-in, the same mark across a restart", async () => {
    const markOf = (store: Map<string, string>) =>
      (JSON.parse(store.get(`device-sign-in ${origin}`) ?? "{}") as { machineMark?: string })
        .machineMark;
    // A server that names no organisation: the sign-in's own mark, kept with it.
    const first = await setUp();
    await first.device.signIn(origin);
    const own = markOf(first.store);
    expect(own).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    await first.device.close();
    const again = await setUp({}, first.store);
    await again.waitFor(() => again.device.state().servers[0]?.problem === undefined);
    expect(markOf(first.store)).toBe(own);
    await again.device.close();
    // One kept from before marks were: given its own as it is restored, and that one kept.
    const stored = JSON.parse(first.store.get(`device-sign-in ${origin}`) ?? "{}") as object;
    const { machineMark: _gone, ...before } = stored as { machineMark?: string };
    first.store.set(`device-sign-in ${origin}`, JSON.stringify(before));
    const restored = await setUp({}, first.store);
    // Its first renewal gives it its mark.
    await restored.waitFor(() => markOf(first.store) !== undefined);
    const given = markOf(first.store);
    expect(given).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    await restored.device.close();
    expect(markOf((await setUp({}, first.store)).store)).toBe(given);
  });

  it("marks the same person's sign-ins alike in one organisation, apart in another", async () => {
    const marks: Array<string | undefined> = [];
    for (const organization of ["org-a", "org-a", "org-b"]) {
      fake.state.organization = organization;
      const { device, store } = await setUp();
      await device.signIn(origin);
      marks.push(
        (JSON.parse(store.get(`device-sign-in ${origin}`) ?? "{}") as { machineMark?: string })
          .machineMark,
      );
      await device.close();
    }
    // Signing in again to the same organisation reaches what was made before; another doesn't.
    expect(marks[0]).toBe(marks[1]);
    expect(marks[2]).not.toBe(marks[0]);
  });

  it("takes a sign-in's organisation mark from its renewal, its own records moving with it", async () => {
    const stored = (store: Map<string, string>) =>
      JSON.parse(store.get(`device-sign-in ${origin}`) ?? "{}") as {
        machineMark?: string;
        formerMarks?: string[];
      };
    // The organisation's mark, as signing in there gives it.
    // One keychain throughout, as one computer's.
    const keychain = new Map<string, string>();
    fake.state.organization = "org-a";
    const fresh = await setUp({}, keychain);
    await fresh.device.signIn(origin);
    const orgMark = stored(fresh.store).machineMark;
    await fresh.device.signOut(origin);
    await fresh.device.close();
    for (const before of ["kept from before marks", "marked as its own"] as const) {
      // Signed in where the server named no organisation: one of its own, or none yet.
      fake.state.organization = undefined;
      const first = await setUp({}, keychain);
      await first.device.signIn(origin);
      const own = stored(first.store).machineMark;
      if (before === "kept from before marks") {
        const { machineMark: _gone, ...kept } = stored(first.store);
        first.store.set(`device-sign-in ${origin}`, JSON.stringify(kept));
      }
      await first.device.close();
      // Restored after the server began naming it: its renewal gives the organisation's mark.
      fake.state.organization = "org-a";
      const restored = await setUp({}, first.store);
      await restored.waitFor(() => restored.device.state().servers[0]?.problem === undefined);
      await vi.waitFor(() => expect(stored(first.store).machineMark).toBe(orgMark));
      // What was made under its own mark is its own, and moves with it.
      expect(stored(first.store).formerMarks).toEqual(
        before === "marked as its own" ? [own] : undefined,
      );
      await restored.device.signOut(origin);
      await restored.device.close();
    }
  });

  it("uses a restored sign-in's new mark only once it is kept, so a restart loses nothing", async () => {
    fake.state.namesWorkerMachines = true;
    const markOf = (store: Map<string, string>) =>
      (JSON.parse(store.get(`device-sign-in ${origin}`) ?? "{}") as { machineMark?: string })
        .machineMark;
    // Signed in where the server names no organisation, and kept from before marks were.
    const keychain = new Map<string, string>();
    const first = await setUp({}, keychain);
    await first.device.signIn(origin);
    const { machineMark: _gone, ...before } = JSON.parse(
      keychain.get(`device-sign-in ${origin}`) ?? "{}",
    ) as { machineMark?: string };
    keychain.set(`device-sign-in ${origin}`, JSON.stringify(before));
    await first.device.close();
    const renewals = fake.state.refreshes;
    // Restored with a keychain that takes the rotated refresh token but not the mark: the write
    // of the mark its renewal gives it fails.
    const failing = secretsIn(keychain);
    const restored = await setUp(
      {
        secrets: {
          ...failing,
          set: async (name, value) => {
            if ((JSON.parse(value) as { machineMark?: string }).machineMark !== undefined)
              throw new Error("The keychain didn't take it.");
            return failing.set(name, value);
          },
        },
      },
      keychain,
    );
    // Its first renewal came, and the workspaces it lists after it.
    await restored.waitFor(
      () =>
        fake.state.refreshes > renewals &&
        (restored.device.state().servers[0]?.workspaces.length ?? 0) > 0,
    );
    // No mark was kept, so none is used: nothing is made under a mark a restart would lose.
    expect(markOf(keychain)).toBeUndefined();
    expect(restored.device.workerMachineMarks()).toEqual([]);
    expect(restored.device.workerMachineServer().ok).toBe(false);
    await restored.device.close();
    // Restored again with a keychain that takes it: the mark used is the one kept.
    const again = await setUp({}, keychain);
    await again.waitFor(() => again.device.workerMachineMarks().length > 0);
    const kept = markOf(keychain);
    expect(kept).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(again.device.workerMachineMarks()).toEqual([
      { origin, account: kept, formerAccounts: [] },
    ]);
    await again.device.close();
  });

  it("takes the organisation's mark from a renewal of a sign-in made in this run, not only at restart", async () => {
    fake.state.namesWorkerMachines = true;
    const { device, store } = await setUp();
    await device.signIn(origin);
    const own = (
      JSON.parse(store.get(`device-sign-in ${origin}`) ?? "{}") as { machineMark: string }
    ).machineMark;
    expect(device.workerMachineMarks()).toEqual([{ origin, account: own, formerAccounts: [] }]);
    // The server begins naming the organisation; the next renewal brings it.
    fake.state.organization = "org-a";
    clock += 3_600_000;
    await device.refresh(origin);
    const [marks] = device.workerMachineMarks();
    expect(marks?.account).not.toBe(own);
    expect(marks?.formerAccounts).toEqual([own]);
    expect(
      (JSON.parse(store.get(`device-sign-in ${origin}`) ?? "{}") as { machineMark: string })
        .machineMark,
    ).toBe(marks?.account);
    await device.close();
  });

  it("keeps a pause across a restart until the person lifts it", async () => {
    const first = await setUp();
    await first.device.signIn(origin);
    await first.device.close();
    // Paused as the limits pause it, and saved so.
    const file = join(dataDir, "device-settings.json");
    const key = createHmac(
      "sha256",
      Buffer.from(first.store.get("device-files") ?? "", "base64url"),
    )
      .update("gram-device-settings-v1")
      .digest();
    const read = await readDeviceSettings(file, key);
    if (!read.ok) throw new Error("unreadable");
    await writeDeviceSettings(file, key, {
      ...read.settings,
      servers: read.settings.servers.map((server) => ({ ...server, paused: true })),
    });
    const second = await setUp({}, first.store);
    expect(second.device.state().servers[0]?.paused).toBe(true);
    await second.device.liftPause(origin);
    expect(second.device.state().servers[0]?.paused).toBe(false);
    await second.device.close();
    const third = await setUp({}, first.store);
    expect(third.device.state().servers[0]?.paused).toBe(false);
  });

  it("takes back every turn's grant when the person steps away", async () => {
    const { device, present } = await setUp();
    await device.signIn(origin);
    await device.lend(origin, "w1", {
      folders: [{ path: project, label: "app" }],
      readOnly: false,
    });
    const grants = device.grants(origin);
    grants?.mint({ origin, workspace: "w1", thread: "t1" });
    expect(grants?.size()).toBe(1);
    present.now = false;
    for (const changed of present.listeners) changed();
    expect(grants?.size()).toBe(0);
  });

  it("signs out: lending stops, the server forgets the device, and the keychain is cleared", async () => {
    const { device, store } = await setUp();
    await device.signIn(origin);
    await device.lend(origin, "w1", {
      folders: [{ path: project, label: "app" }],
      readOnly: false,
    });
    await device.signOut(origin);
    expect(device.state().servers).toEqual([]);
    expect(fake.state.forgotten).toHaveLength(1);
    expect([...store.keys()]).toEqual(["device-files"]);
    expect(device.grants(origin)).toBeUndefined();
  });

  it("lends nothing the settings can't keep, and the next save still works", async () => {
    const { device, present } = await setUp();
    await device.signIn(origin);
    expect(
      await device.lend(origin, "w1", {
        folders: [{ path: project, label: "x".repeat(200) }],
        readOnly: false,
      }),
    ).toMatchObject({ ok: false });
    expect(device.state().servers[0]?.workspaces[0]?.lending).toBe("off");
    present.now = false;
    for (const changed of present.listeners) changed();
    present.now = true;
    for (const changed of present.listeners) changed();
    await settle();
    expect(dials).toEqual([]);
    expect(
      await device.lend(origin, "w1", {
        folders: [{ path: project, label: "app" }],
        readOnly: false,
      }),
    ).toEqual({ ok: true });
  });

  it("keeps a server it couldn't reach at start, pause and folders, until it can", async () => {
    const first = await setUp();
    await first.device.signIn(origin);
    await first.device.lend(origin, "w1", {
      folders: [{ path: project, label: "app" }],
      readOnly: false,
    });
    await first.device.close();
    const file = join(dataDir, "device-settings.json");
    const key = settingsKey(first.store);
    const read = await readDeviceSettings(file, key);
    if (!read.ok) throw new Error("unreadable");
    await writeDeviceSettings(file, key, {
      ...read.settings,
      servers: read.settings.servers.map((server) => ({ ...server, paused: true })),
    });

    const other = fakeServer();
    const otherOrigin = await other.start();
    let online = false;
    const flaky: typeof fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!online && url.startsWith(origin)) throw new TypeError("offline");
      return fetch(input, init);
    };
    try {
      const second = await setUp({ fetch: flaky }, first.store);
      expect(second.device.state().servers[0]).toMatchObject({
        origin,
        signedIn: false,
        paused: true,
        problem: expect.any(String),
      });
      expect(second.device.state().servers[0]?.ended).toBeUndefined();
      // Not reached is not signed out: a worker machine's call says so, and is asked again.
      const call = await second.device.workerMachineCall(origin, "status", {
        name: "worker-0123456789",
      });
      expect(call).toMatchObject({ ok: false });
      expect("signIn" in call).toBe(false);
      // Signing in elsewhere doesn't erase it.
      expect(await second.device.signIn(otherOrigin)).toEqual({ ok: true });
      const after = await readDeviceSettings(file, key);
      if (!after.ok) throw new Error("unreadable");
      expect(after.settings.servers.find((server) => server.origin === origin)).toMatchObject({
        paused: true,
        workspaces: [{ id: "w1" }],
      });
      // Back online, trying again brings it back as it was.
      online = true;
      expect(await second.device.refresh(origin)).toEqual({ ok: true });
      const restored = () =>
        second.device.state().servers.find((server) => server.origin === origin);
      await second.waitFor(() => (restored()?.workspaces.length ?? 0) > 0);
      expect(restored()).toMatchObject({ signedIn: true, paused: true });
      expect(restored()?.workspaces[0]?.lending).toBe("resume");
    } finally {
      other.server.closeAllConnections();
      other.server.close();
    }
  });

  it("signs in to one server once at a time", async () => {
    let opened = 0;
    const { device } = await setUp({
      openBrowser: async (url) => {
        opened += 1;
        await new Promise((later) => setTimeout(later, 50));
        return browser(url);
      },
    });
    const both = await Promise.all([device.signIn(origin), device.signIn(origin)]);
    expect(both.filter((done) => done.ok)).toHaveLength(1);
    expect(opened).toBe(1);
    expect(fake.state.names).toHaveLength(1);
    expect(device.state().servers).toHaveLength(1);
  });

  it("leaves no key behind from a sign-in that didn't finish", async () => {
    fake.state.lieAboutId = true;
    const { device, store } = await setUp();
    expect(await device.signIn(origin)).toMatchObject({ ok: false });
    expect([...store.keys()]).toEqual(["device-files"]);
    fake.state.lieAboutId = false;
    const stopped = new AbortController();
    const second = await setUp({ openBrowser: async () => stopped.abort() });
    expect(await second.device.signIn(origin, stopped.signal)).toMatchObject({ ok: false });
    expect([...second.store.keys()]).toEqual(["device-files"]);
  });

  it("lets the person sign in again after the server ends the sign-in", async () => {
    const { device, store } = await setUp();
    await device.signIn(origin);
    await device.lend(origin, "w1", {
      folders: [{ path: project, label: "app" }],
      readOnly: false,
    });
    fake.state.refresh.clear();
    clock += 2 * 60 * 60_000;
    expect(await device.refresh(origin)).toMatchObject({ ok: false });
    await settle();
    expect(device.state().servers[0]).toMatchObject({
      signedIn: false,
      ended: true,
      problem: "The server ended the sign-in. Sign in again.",
    });
    // A worker machine's call isn't sent, and says this computer is signed out, not offline.
    expect(
      await device.workerMachineCall(origin, "status", { name: "worker-0123456789" }),
    ).toMatchObject({ ok: false, signIn: true, why: expect.stringMatching(/signed out of/) });
    expect(store.has(`device-sign-in ${origin}`)).toBe(false);
    // So does the next start, which finds no sign-in kept.
    const next = await setUp({}, new Map(store));
    expect(next.device.state().servers[0]).toMatchObject({ signedIn: false, ended: true });
    expect(
      await next.device.workerMachineCall(origin, "status", { name: "worker-0123456789" }),
    ).toMatchObject({ ok: false, signIn: true });
    await next.device.close();
    expect(device.grants(origin)?.size()).toBe(0);
    expect(await device.signIn(origin)).toEqual({ ok: true });
    expect(device.state().servers).toHaveLength(1);
    expect(device.state().servers[0]?.signedIn).toBe(true);
    // What was lent waits to be resumed, never on by itself.
    expect(device.state().servers[0]?.workspaces[0]?.lending).toBe("resume");
  });

  it("keeps the refresh token a renewal under way at quit rotates, so the next start is signed in", async () => {
    let hold: PromiseWithResolvers<void> | undefined;
    let asked = false;
    const slow: typeof fetch = async (input, init) => {
      const body = typeof init?.body === "string" ? init.body : "";
      if (hold !== undefined && body.includes("grant_type=refresh_token")) {
        asked = true;
        await hold.promise;
      }
      return fetch(input, init);
    };
    const first = await setUp({ fetch: slow });
    expect(await first.device.signIn(origin)).toEqual({ ok: true });
    hold = Promise.withResolvers<void>();
    clock += 2 * 60 * 60_000;
    const refreshing = first.device.refresh(origin);
    await vi.waitUntil(() => asked, { timeout: 1_000, interval: 2 });
    // The quit begins with the renewal at the server, which rotates as it answers, a moment later.
    // What the keychain holds as the close ends is all a process that exits then keeps.
    const kept = first.device.close().then(() => new Map(first.store));
    await new Promise((later) => setTimeout(later, 20));
    hold.resolve();
    const atExit = await kept;
    await refreshing;
    const next = await setUp({}, atExit);
    const restored = () => next.device.state().servers[0];
    await next.waitFor(() => (restored()?.workspaces.length ?? 0) > 0 || !restored()?.signedIn);
    expect(next.device.state().servers[0]).toMatchObject({ signedIn: true });
    expect(next.device.state().servers[0]?.ended).toBeUndefined();
  });

  it("resumes nothing while what the organisation allows isn't known", async () => {
    const first = await setUp();
    await first.device.signIn(origin);
    await first.device.lend(origin, "w1", {
      folders: [{ path: project, label: "app" }],
      readOnly: false,
    });
    await first.device.close();
    fake.state.workspacesStatus = 500;
    dials.length = 0;
    const again = await setUp({}, first.store);
    await again.waitFor(() => again.device.state().servers[0]?.problem !== undefined);
    expect(await again.device.resume(origin, "w1")).toMatchObject({ ok: false });
    await settle();
    expect(dials).toEqual([]);
  });

  it("won't resume a folder that was deleted and made again", async () => {
    const first = await setUp();
    await first.device.signIn(origin);
    await first.device.lend(origin, "w1", {
      folders: [{ path: project, label: "app" }],
      readOnly: false,
    });
    await first.device.close();
    await fs.rm(project, { recursive: true });
    await fs.mkdir(project);
    const again = await setUp({}, first.store);
    await again.waitFor(() => (again.device.state().servers[0]?.workspaces.length ?? 0) > 0);
    expect(await again.device.resume(origin, "w1")).toMatchObject({ ok: false });
  });

  it("finishes no sign-in once it is closed", async () => {
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const { device, store } = await setUp({
      confirmServer: async () => {
        await held;
        return true;
      },
    });
    const signing = device.signIn(origin);
    await settle();
    await device.close();
    release();
    expect(await signing).toMatchObject({ ok: false });
    expect(device.state().servers).toEqual([]);
    expect([...store.keys()]).toEqual(["device-files"]);
    expect(fake.state.names).toEqual([]);
  });

  it("starts afresh from edited settings only when the person chooses", async () => {
    const first = await setUp();
    await first.device.signIn(origin);
    await first.device.close();
    const file = join(dataDir, "device-settings.json");
    await fs.writeFile(file, "{}");
    const edited = await setUp({}, first.store);
    expect(edited.device.state().unavailable).toBe("settings-edited");
    expect(await edited.device.startAfresh()).toEqual({ ok: true });
    expect(edited.device.state().unavailable).toBeUndefined();
    const aside = (await fs.readdir(dataDir)).filter((name) => name.includes(".edited-"));
    expect(aside.some((name) => name.startsWith("device-settings.json."))).toBe(true);
    expect((await readDeviceSettings(file, settingsKey(first.store))).ok).toBe(true);
  });

  it("keeps the sign-in it had when signing in there again fails", async () => {
    const first = await setUp();
    await first.device.signIn(origin);
    await first.device.close();
    let online = false;
    const flaky = offlineUnless(() => online, origin);
    const second = await setUp({ fetch: flaky }, first.store);
    expect(second.device.state().servers[0]?.signedIn).toBe(false);
    online = true;
    fake.state.lieAboutId = true;
    expect(await second.device.signIn(origin)).toMatchObject({ ok: false });
    fake.state.lieAboutId = false;
    expect(first.store.has(`device-sign-in ${origin}`)).toBe(true);
    expect(await second.device.refresh(origin)).toEqual({ ok: true });
  });

  it("brings a server back by one way at a time, and the sign-in keeps what was lent", async () => {
    const first = await setUp();
    await first.device.signIn(origin);
    await first.device.lend(origin, "w1", {
      folders: [{ path: project, label: "app" }],
      readOnly: false,
    });
    await first.device.close();
    let online = false;
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const second = await setUp(
      {
        fetch: offlineUnless(() => online, origin),
        openBrowser: async (url) => {
          await held;
          return browser(url);
        },
      },
      first.store,
    );
    online = true;
    const signing = second.device.signIn(origin);
    await settle();
    expect(await second.device.refresh(origin)).toMatchObject({ ok: false });
    release();
    expect(await signing).toEqual({ ok: true });
    expect(second.device.state().servers).toHaveLength(1);
    expect(second.device.state().servers[0]?.workspaces[0]?.lending).toBe("resume");
    await second.device.signOut(origin);
    expect(second.device.state().servers).toEqual([]);
  });

  it("keeps a server out of the sidebar across a restart, and its workspaces' names offline", async () => {
    const first = await setUp();
    await first.device.signIn(origin);
    expect(first.device.state().servers[0]).toMatchObject({
      sidebar: true,
      listed: [{ id: "w1", name: "Platform" }],
    });
    await first.device.showInSidebar(origin, false);
    await first.device.close();
    const second = await setUp({ fetch: offlineUnless(() => false, origin) }, first.store);
    expect(second.device.state().servers[0]).toMatchObject({
      signedIn: false,
      sidebar: false,
      listed: [{ id: "w1", name: "Platform" }],
    });
    await second.device.showInSidebar(origin, true);
    expect(second.device.state().servers[0]?.sidebar).toBe(true);
    await second.device.close();
    const third = await setUp({}, first.store);
    await third.waitFor(() => third.device.state().servers[0]?.workspaces.length === 1);
    expect(third.device.state().servers[0]).toMatchObject({ signedIn: true, sidebar: true });
  });

  it("keeps at most sixteen servers, even signing in to two at once", async () => {
    const first = await setUp();
    await first.device.signIn(origin);
    await first.device.signOut(origin);
    await first.device.close();
    const file = join(dataDir, "device-settings.json");
    const key = settingsKey(first.store);
    // Fifteen servers saved that can't be reached: each is kept as saved.
    await writeDeviceSettings(file, key, {
      v: 1,
      servers: Array.from({ length: 15 }, (_, i) => ({
        origin: `https://gone-${i}.invalid`,
        paused: false,
        workspaces: [],
      })),
    });
    const other = fakeServer();
    const otherOrigin = await other.start();
    try {
      const second = await setUp({}, first.store);
      expect(second.device.state().servers).toHaveLength(15);
      const both = await Promise.all([
        second.device.signIn(origin),
        second.device.signIn(otherOrigin),
      ]);
      expect(both.filter((done) => done.ok)).toHaveLength(1);
      expect(second.device.state().servers).toHaveLength(16);
      const after = await readDeviceSettings(file, key);
      expect(after.ok && after.settings.servers.length).toBe(16);
    } finally {
      other.server.closeAllConnections();
      other.server.close();
    }
  });

  it("dials nothing for a lend until the settings keep it", async () => {
    const { device, present } = await setUp();
    await device.signIn(origin);
    // The settings can't be written: a folder stands where the file goes.
    const file = join(dataDir, "device-settings.json");
    await fs.rm(file, { force: true });
    await fs.mkdir(join(file, "block"), { recursive: true });
    const done = { now: false };
    const lending = device
      .lend(origin, "w1", { folders: [{ path: project, label: "app" }], readOnly: false })
      .finally(() => {
        done.now = true;
      });
    while (!done.now) {
      for (const changed of present.listeners) changed();
      await new Promise((later) => setImmediate(later));
    }
    expect(await lending).toMatchObject({ ok: false });
    await settle();
    expect(dials).toEqual([]);
    expect(device.state().servers[0]?.workspaces[0]?.lending).toBe("off");
  });

  it("keeps every saved server in the settings while start is still finding them", async () => {
    const other = fakeServer();
    const otherOrigin = await other.start();
    try {
      const first = await setUp();
      await first.device.signIn(origin);
      await first.device.signIn(otherOrigin);
      for (const each of [origin, otherOrigin])
        await first.device.lend(each, "w1", {
          folders: [{ path: project, label: "app" }],
          readOnly: false,
        });
      await first.device.close();
      const file = join(dataDir, "device-settings.json");
      const key = settingsKey(first.store);
      const { promise: held, resolve: release } = Promise.withResolvers<void>();
      const slow: typeof fetch = async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.startsWith(otherOrigin) && url.includes("well-known")) await held;
        return fetch(input, init);
      };
      const starting = setUp({ fetch: slow }, first.store);
      // The first server's workspace is let go meanwhile, which saves.
      fake.state.workspaces = [];
      // Once that save has happened (the first server's workspace is gone from it)…
      const mid = await vi.waitFor(async () => {
        const read = await readDeviceSettings(file, key);
        expect(
          read.ok && read.settings.servers.find((server) => server.origin === origin)?.workspaces,
        ).toEqual([]);
        return read;
      });
      // …the server start is still finding is in it too.
      expect(mid.ok && mid.settings.servers.map((server) => server.origin).toSorted()).toEqual(
        [origin, otherOrigin].toSorted(),
      );
      release();
      await starting;
    } finally {
      other.server.closeAllConnections();
      other.server.close();
    }
  });

  it("counts a server signed in to again once toward the limit", async () => {
    const first = await setUp();
    await first.device.signIn(origin);
    await first.device.close();
    const file = join(dataDir, "device-settings.json");
    const key = settingsKey(first.store);
    // Fourteen kept that can't be reached, and this one with its sign-in gone: fifteen.
    await writeDeviceSettings(file, key, {
      v: 1,
      servers: [
        ...Array.from({ length: 14 }, (_, i) => ({
          origin: `https://gone-${i}.invalid`,
          paused: false,
          workspaces: [],
        })),
        { origin, paused: false, workspaces: [] },
      ],
    });
    first.store.delete(`device-sign-in ${origin}`);
    const other = fakeServer();
    const otherOrigin = await other.start();
    try {
      const { promise: held, resolve: release } = Promise.withResolvers<void>();
      const second = await setUp(
        {
          openBrowser: async (url) => {
            if (url.startsWith(origin)) await held;
            return browser(url);
          },
        },
        first.store,
      );
      expect(second.device.state().servers).toHaveLength(15);
      const again = second.device.signIn(origin);
      await settle();
      expect(await second.device.signIn(otherOrigin)).toEqual({ ok: true });
      release();
      expect(await again).toEqual({ ok: true });
      expect(second.device.state().servers).toHaveLength(16);
    } finally {
      other.server.closeAllConnections();
      other.server.close();
    }
  });

  it("brings back no server the person signed out of while it was being found", async () => {
    const first = await setUp();
    await first.device.signIn(origin);
    await first.device.close();
    let online = false;
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const slow: typeof fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!online && url.startsWith(origin)) throw new TypeError("offline");
      if (url.startsWith(origin) && url.includes("well-known")) await held;
      return fetch(input, init);
    };
    const second = await setUp({ fetch: slow }, first.store);
    online = true;
    const trying = second.device.refresh(origin);
    await settle();
    await second.device.signOut(origin);
    release();
    expect(await trying).toMatchObject({ ok: false });
    expect(second.device.state().servers).toEqual([]);
  });

  it("resumes only the folders shown, and keeps reads only when it said so", async () => {
    const first = await setUp();
    await first.device.signIn(origin);
    await first.device.lend(origin, "w1", {
      folders: [{ path: project, label: "app" }],
      readOnly: false,
    });
    await first.device.close();
    const again = await setUp({}, first.store);
    await again.waitFor(() => (again.device.state().servers[0]?.workspaces.length ?? 0) > 0);
    const lent = again.device.state().servers[0]?.workspaces[0];
    const ids = lent?.folders.map((folder) => folder.id) ?? [];
    expect(
      await again.device.resume(origin, "w1", { folders: ["f-0000000000000000"], readOnly: false }),
    ).toMatchObject({ ok: false });
    expect(await again.device.resume(origin, "w1", { folders: ids, readOnly: true })).toEqual({
      ok: true,
    });
    expect(again.device.state().servers[0]?.workspaces[0]).toMatchObject({
      lending: "on",
      readOnly: true,
    });
  });

  it("lends no folder whose path now leads elsewhere", async () => {
    const { device } = await setUp();
    await device.signIn(origin);
    const link = join(base, "code", "link");
    await fs.symlink(project, link);
    expect(
      await device.lend(origin, "w1", { folders: [{ path: link, label: "app" }], readOnly: false }),
    ).toMatchObject({ ok: false });
  });

  it("lends no folder that isn't the one shown, though it has the same path", async () => {
    const { device } = await setUp();
    await device.signIn(origin);
    const real = await fs.realpath(project);
    const shown = await fs.stat(real);
    await fs.rename(real, `${real}-moved`);
    await fs.mkdir(real);
    expect(
      await device.lend(origin, "w1", {
        folders: [{ path: real, label: "app", seen: { device: shown.dev, inode: shown.ino } }],
        readOnly: false,
      }),
    ).toMatchObject({ ok: false, why: expect.stringContaining("changed since you chose it") });
  });
});

const optionsFor = async (): Promise<HostedDeviceOptions> => ({
  dataDir,
  secrets: secretsIn(new Map()),
  fetch,
  openBrowser: browser,
  confirmServer: async () => true,
  ask: () => new Promise(() => undefined),
  presence: { present: () => true, known: () => true, onChange: () => () => undefined },
  bounds: { home: join(base, "home"), ownFolders: [dataDir], agentHomes: [] },
  environment: () => ({ env: {}, secrets: [] }),
  machineName: "laptop",
  platform: "linux",
  now: () => clock,
  elapsed: () => clock,
  connect: () => Effect.never,
});

const settingsKey = (store: Map<string, string>) =>
  createHmac("sha256", Buffer.from(store.get("device-files") ?? "", "base64url"))
    .update("gram-device-settings-v1")
    .digest();

/** A fetch that can't reach one origin until `online` says so. */
const offlineUnless =
  (online: () => boolean, unreachable: string): typeof fetch =>
  async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!online() && url.startsWith(unreachable)) throw new TypeError("offline");
    return fetch(input, init);
  };

const settle = () => new Promise((later) => setTimeout(later, 30));

const line = (what: string): DeviceLogEntry => ({
  time: clock,
  origin: "https://hosted.example",
  workspace: "w1",
  thread: "t1",
  threadTitle: "Fix it",
  folder: "/work/app",
  kind: "exec",
  what,
  answer: "allowed",
  exitCode: 0,
});

/** Writes lines with this machine's log key, as the device would have, before it starts. */
const logged = async (store: Map<string, string>, whats: ReadonlyArray<string>) => {
  store.set("device-files", Buffer.alloc(32, 7).toString("base64url"));
  const key = createHmac("sha256", Buffer.alloc(32, 7)).update("gram-device-log-v1").digest();
  const log = await openDeviceLog(join(dataDir, "device-log.jsonl"), key);
  for (const what of whats) await log.append(line(what));
  await log.close();
};

describe("the activity list", () => {
  it("lists the newest lines first, at most as many as asked", async () => {
    const store = new Map<string, string>();
    await logged(store, ["one", "two", "three"]);
    const { device } = await setUp({}, store);
    const read = await device.activity(2);
    expect(read).toMatchObject({ kept: true, intact: true, setAside: false, more: true });
    expect(read.entries.map((entry) => entry.what)).toEqual(["three", "two"]);
    expect((await device.activity(10)).more).toBe(false);
    // Asked again while a read is under way, it is that read.
    expect(device.activity(10)).toBe(device.activity(10));
  });

  it("says when the record was changed, and lists only what came before", async () => {
    const store = new Map<string, string>();
    await logged(store, ["one", "two", "three"]);
    const { device } = await setUp({}, store);
    const file = join(dataDir, "device-log.jsonl");
    const text = await fs.readFile(file, "utf8");
    await fs.writeFile(file, text.replace("two", "tw0"));
    const read = await device.activity(10);
    expect(read.intact).toBe(false);
    expect(read.entries.map((entry) => entry.what)).toEqual(["one"]);
  });

  it("keeps no record without a keyring", async () => {
    const { device } = await setUp({
      secrets: secretsIn(new Map(), false),
    });
    expect(await device.activity(10)).toEqual({
      kept: false,
      intact: true,
      setAside: false,
      entries: [],
      more: false,
    });
  });
});

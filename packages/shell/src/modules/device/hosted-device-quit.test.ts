// A quit while a renewal of a hosted sign-in is under way: the refresh token it rotates is kept,
// so the next start is still signed in, and no renewal starts once the quit has begun. Whatever
// the close's other steps do, and also while the device is still restoring its sign-ins.

import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { browser, fakeServer } from "./hosted-fake.ts";
import { type HostedDevice, type HostedDeviceOptions, makeHostedDevice } from "./hosted-device.ts";

let fake: ReturnType<typeof fakeServer>;
let origin: string;
let base: string;
let clock = 0;
const devices: Array<HostedDevice> = [];

const setUp = async (
  more: Partial<HostedDeviceOptions> = {},
  store = new Map<string, string>(),
) => {
  const device = await makeHostedDevice({
    dataDir: join(base, "data"),
    secrets: {
      strong: async () => true,
      get: async (name) => store.get(name),
      set: async (name, value) => {
        store.set(name, value);
      },
      remove: async (name) => {
        store.delete(name);
      },
    },
    fetch,
    openBrowser: browser,
    confirmServer: async () => true,
    ask: () => new Promise(() => undefined),
    presence: { present: () => true, known: () => true, onChange: () => () => undefined },
    bounds: { home: join(base, "home"), ownFolders: [join(base, "data")], agentHomes: [] },
    environment: () => ({ env: {}, secrets: [] }),
    machineName: "Ada's laptop",
    platform: "linux",
    now: () => clock,
    elapsed: () => clock,
    connect: () => Effect.never,
    ...more,
  });
  devices.push(device);
  return { device, store };
};

beforeEach(async () => {
  fake = fakeServer();
  origin = await fake.start();
  clock = 1_000_000;
  base = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "gram-hosted-quit-")));
  await fs.mkdir(join(base, "data"), { recursive: true });
  await fs.mkdir(join(base, "home"), { recursive: true });
});
afterEach(async () => {
  for (const device of devices.splice(0)) await device.close();
  fake.server.closeAllConnections();
  fake.server.close();
  await fs.rm(base, { recursive: true, force: true });
});

/** Signed in, with a renewal at the server that answers only once released: as a quit begins. */
const renewalAtQuit = async (more: Partial<HostedDeviceOptions> = {}) => {
  let hold: PromiseWithResolvers<void> | undefined;
  let asked = false;
  const slow: typeof fetch = async (input, init) => {
    if (hold !== undefined && String(init?.body ?? "").includes("grant_type=refresh_token")) {
      asked = true;
      await hold.promise;
    }
    return fetch(input, init);
  };
  const first = await setUp({ fetch: slow, ...more });
  expect(await first.device.signIn(origin)).toEqual({ ok: true });
  const held = Promise.withResolvers<void>();
  hold = held;
  clock += 2 * 60 * 60_000;
  void first.device.refresh(origin);
  await vi.waitUntil(() => asked, { timeout: 1_000, interval: 2 });
  return { first, release: () => held.resolve() };
};

/** The next start, from what the keychain held at exit, is still signed in to the server. */
const expectSignedInFrom = async (atExit: Map<string, string>) => {
  const next = await setUp({}, atExit);
  const restored = () => next.device.state().servers.find((server) => server.origin === origin);
  await vi.waitUntil(
    () => (restored()?.workspaces.length ?? 0) > 0 || restored()?.signedIn === false,
    {
      timeout: 2_000,
      interval: 2,
    },
  );
  expect(restored()).toMatchObject({ signedIn: true });
  expect(restored()?.ended).toBeUndefined();
};

describe("a quit during a renewal of a hosted sign-in", () => {
  it("keeps the refresh token a renewal under way at quit rotates, and starts none after", async () => {
    const { first, release } = await renewalAtQuit();
    const refreshes = fake.state.refreshes;
    // What the keychain holds as the close ends is all a process that exits then keeps.
    const kept = first.device.close().then(() => new Map(first.store));
    // Asked for once the quit began, behind the renewal under way: it never reaches the server.
    const late = first.device.moveThread(origin, "w1", { format: 1 });
    release();
    const atExit = await kept;
    expect(await late).toEqual({ ok: false, why: "Gram is closing." });
    expect(fake.state.refreshes).toBe(refreshes + 1);
    await expectSignedInFrom(atExit);
  });

  it("settles a renewal at quit whatever the close's other steps do", async () => {
    let failed = false;
    const { first, release } = await renewalAtQuit({
      presence: {
        present: () => true,
        known: () => true,
        // The lock signal's watch can't be let go, the first time.
        onChange: () => () => {
          if (failed) return;
          failed = true;
          throw new Error("the lock signal went away");
        },
      },
    });
    const kept = first.device.close().then(
      () => undefined,
      () => new Map(first.store),
    );
    const late = first.device.moveThread(origin, "w1", { format: 1 });
    release();
    const atExit = await kept;
    expect(atExit).toBeInstanceOf(Map);
    expect(await late).toEqual({ ok: false, why: "Gram is closing." });
    await expectSignedInFrom(atExit ?? new Map());
  });

  it("settles a renewal its restore started when the app quits while it still restores", async () => {
    const other = fakeServer();
    const otherOrigin = await other.start();
    try {
      const first = await setUp();
      expect(await first.device.signIn(origin)).toEqual({ ok: true });
      expect(await first.device.signIn(otherOrigin)).toEqual({ ok: true });
      await first.device.close();
      const hold = Promise.withResolvers<void>();
      let asked = false;
      const slow: typeof fetch = async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.startsWith(origin) && String(init?.body ?? "").includes("refresh_token")) {
          asked = true;
          await hold.promise;
        }
        // The other server doesn't answer: its restore waits on it until stopped.
        if (url.startsWith(otherOrigin))
          await new Promise((_, refuse) =>
            init?.signal?.addEventListener("abort", () => refuse(new Error("stopped")), {
              once: true,
            }),
          );
        return fetch(input, init);
      };
      const stopping = new AbortController();
      let made = false;
      const making = setUp({ fetch: slow, stopping: stopping.signal }, first.store).then(
        ({ device }) => {
          made = true;
          return device;
        },
      );
      // The first server is restored and renewing; the second holds the start.
      await vi.waitUntil(() => asked, { timeout: 1_000, interval: 2 });
      stopping.abort();
      await vi.waitUntil(() => made, { timeout: 1_000, interval: 2 });
      const device = await making;
      const kept = device.close().then(() => new Map(first.store));
      hold.resolve();
      await expectSignedInFrom(await kept);
    } finally {
      other.server.closeAllConnections();
      other.server.close();
    }
  });
});

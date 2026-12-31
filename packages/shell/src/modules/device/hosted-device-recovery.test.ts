// A server out of reach, or one that refuses: what the person chose meanwhile holds, and a refusal,
// which waiting never changes, is told apart from a server that is only down.

import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type HostedDevice, makeHostedDevice } from "./hosted-device.ts";
import { browser, fakeServer } from "./hosted-fake.ts";

let fake: ReturnType<typeof fakeServer>;
let origin: string;
let base: string;
const store = new Map<string, string>();
const devices: Array<HostedDevice> = [];

const start = async (fetching: typeof fetch = fetch, stopping?: AbortSignal) => {
  const device = await makeHostedDevice({
    dataDir: join(base, "data"),
    secrets: {
      strong: async () => true,
      get: async (name) => store.get(name),
      set: async (name, value) => void store.set(name, value),
      remove: async (name) => void store.delete(name),
    },
    fetch: fetching,
    openBrowser: browser,
    confirmServer: async () => true,
    ask: () => new Promise(() => undefined),
    presence: { present: () => true, known: () => true, onChange: () => () => undefined },
    bounds: { home: join(base, "home"), ownFolders: [join(base, "data")], agentHomes: [] },
    environment: () => ({ env: {}, secrets: [] }),
    machineName: "Ada's laptop",
    platform: "linux",
    now: () => 1_000_000,
    elapsed: () => 1_000_000,
    connect: () => Effect.never,
    ...(stopping === undefined ? {} : { stopping }),
  });
  devices.push(device);
  return { device, server: () => device.state().servers[0] };
};

beforeEach(async () => {
  store.clear();
  fake = fakeServer();
  origin = await fake.start();
  base = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "gram-hosted-pause-")));
  await fs.mkdir(join(base, "data"), { recursive: true });
  await fs.mkdir(join(base, "home"), { recursive: true });
});
afterEach(async () => {
  for (const device of devices.splice(0)) await device.close();
  fake.server.closeAllConnections();
  fake.server.close();
  await fs.rm(base, { recursive: true, force: true });
});

const startedOutOfReach = async () => {
  const first = await start();
  expect(await first.device.signIn(origin)).toEqual({ ok: true });
  await first.device.close();
  let online = false;
  const asked = Promise.withResolvers<void>();
  const answers = Promise.withResolvers<void>();
  const { device, server } = await start(async (input, init) => {
    if (!online) throw new TypeError("offline");
    asked.resolve();
    await answers.promise;
    return fetch(input, init);
  });
  expect(server()).toMatchObject({ signedIn: false, paused: false });
  const tryAgain = async () => {
    online = true;
    const done = device.refresh(origin);
    await asked.promise;
    return { done };
  };
  return { device, server, tryAgain, answer: () => answers.resolve() };
};

it.each(["between tries", "during a try"])(
  "holds a pause pressed %s once the server answers, and after a restart",
  async (when) => {
    const { device, server, tryAgain, answer } = await startedOutOfReach();
    if (when === "between tries") await device.pause(origin);
    const { done } = await tryAgain();
    if (when === "during a try") await device.pause(origin);
    answer();
    await done;
    expect(server()?.paused).toBe(true);
    if (server()?.signedIn !== true) await device.refresh(origin);
    await vi.waitUntil(() => (server()?.workspaces.length ?? 0) > 0);
    expect(server()).toMatchObject({ signedIn: true, paused: true });

    await device.close();
    expect((await start()).server()?.paused).toBe(true);
  },
);

it("keeps a pause pressed during the first try when the app quits before that ends", async () => {
  const first = await start();
  expect(await first.device.signIn(origin)).toEqual({ ok: true });
  await first.device.close();
  const quit = new AbortController();
  const asked = Promise.withResolvers<void>();
  const starting = start((_input, init) => {
    asked.resolve();
    return new Promise((_answer, fail) =>
      init?.signal?.addEventListener("abort", () => fail(new TypeError("closing"))),
    );
  }, quit.signal);
  await asked.promise;
  quit.abort();
  const { device } = await starting;
  const paused = device.pause(origin);
  await device.close();
  expect((await start()).server()?.paused).toBe(true);
  await paused;
});

it("lifts a pause before the server answers", async () => {
  const { device, server, tryAgain, answer } = await startedOutOfReach();
  await device.pause(origin);
  expect(server()?.paused).toBe(true);
  await device.liftPause(origin);
  expect(server()?.paused).toBe(false);
  const { done } = await tryAgain();
  answer();
  expect(await done).toEqual({ ok: true });
  expect(server()).toMatchObject({ signedIn: true, paused: false });
});

it("says when the server refuses the list, not when it only fails, until it gives one", async () => {
  const { device, server } = await start();
  expect(await device.signIn(origin)).toEqual({ ok: true });
  fake.state.workspacesStatus = 403;
  const why = "The server refused to list your workspaces.";
  expect(await device.refresh(origin)).toMatchObject({ ok: false, why });
  expect(server()).toMatchObject({ signedIn: true, refused: true, problem: why });
  fake.state.workspacesStatus = 503;
  await device.refresh(origin);
  expect(server()?.problem).toBe("The server refused the call.");
  expect(server()?.refused).toBeUndefined();
  fake.state.workspacesStatus = 403;
  await device.refresh(origin);
  fake.state.workspacesStatus = 200;
  await device.refresh(origin);
  expect([server()?.problem, server()?.refused]).toEqual([undefined, undefined]);
});

it("counts a sign-in that no longer covers the list as refused", async () => {
  const first = await start();
  expect(await first.device.signIn(origin)).toEqual({ ok: true });
  await first.device.close();
  const { server } = await start(async (input, init) =>
    String(init?.body ?? "").includes("grant_type=refresh_token")
      ? Response.json({ error: "invalid_scope" }, { status: 400 })
      : fetch(input, init),
  );
  await vi.waitUntil(() => server()?.problem !== undefined);
  expect(server()).toMatchObject({ refused: true });
});

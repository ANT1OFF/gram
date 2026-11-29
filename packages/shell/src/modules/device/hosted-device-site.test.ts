// Signing out of a server ends the sessions its site's windows hold there, with the sign-in's
// `site:session` token, and says so when the server doesn't confirm it: signed out here either
// way.

import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { browser, fakeServer } from "./hosted-fake.ts";
import { type HostedDevice, makeHostedDevice } from "./hosted-device.ts";
import { SITE_NOT_ENDED } from "./hosted-site-sign-in.ts";

let fake: ReturnType<typeof fakeServer>;
let origin: string;
let base: string;
const devices: Array<HostedDevice> = [];

const setUp = async () => {
  const store = new Map<string, string>();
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
    now: () => 1_000_000,
    elapsed: () => 1_000_000,
    connect: () => Effect.never,
  });
  devices.push(device);
  return device;
};

beforeEach(async () => {
  fake = fakeServer();
  fake.state.siteSessions = true;
  origin = await fake.start();
  base = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "gram-hosted-site-")));
  await fs.mkdir(join(base, "data"), { recursive: true });
  await fs.mkdir(join(base, "home"), { recursive: true });
});
afterEach(async () => {
  for (const device of devices.splice(0)) await device.close();
  fake.server.closeAllConnections();
  fake.server.close();
  await fs.rm(base, { recursive: true, force: true });
});

describe("signing out of a server whose site opens signed in", () => {
  it("ends its windows' sessions there before the sign-in is dropped", async () => {
    const device = await setUp();
    expect(await device.signIn(origin)).toEqual({ ok: true });
    expect(await device.signOut(origin)).toEqual({ ok: true });
    expect(fake.state.siteEnds).toBe(1);
    expect(device.state().servers).toEqual([]);
  });

  it("signs out here all the same when the server doesn't confirm it, and says so", async () => {
    fake.state.siteEndStatus = 503;
    const device = await setUp();
    expect(await device.signIn(origin)).toEqual({ ok: true });
    expect(await device.signOut(origin)).toEqual({ ok: false, why: SITE_NOT_ENDED });
    expect(fake.state.siteEnds).toBe(1);
    expect(device.state().servers).toEqual([]);
  });
});

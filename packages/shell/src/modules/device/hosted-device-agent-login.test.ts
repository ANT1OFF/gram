// The device answers a hosted site's call for an agent's login only for a server it is signed in
// to, a workspace that server listed, and an agent its discovery names: otherwise `refused`, with
// nothing read. The login here is synthetic, and the site's session is a fake.

import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgyRead } from "./agent-login-read.ts";
import type { SiteFetch } from "./agent-login.ts";
import { browser, fakeServer } from "./hosted-fake.ts";
import { type HostedDevice, makeHostedDevice } from "./hosted-device.ts";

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
    now: () => Date.now(),
    elapsed: () => performance.now(),
    connect: () => Effect.never,
  });
  devices.push(device);
  return device;
};

const REFRESH = `synthetic-refresh-${"r".repeat(24)}`;

const fakes = () => {
  const seen: Array<{ readonly url: string; readonly body: string }> = [];
  let reads = 0;
  const asked: Array<unknown> = [];
  const fetch: SiteFetch = async (url, init) => {
    seen.push({ url, body: init.body === undefined ? "" : Buffer.from(init.body).toString() });
    return Response.json({ state: "done", outcome: "connected" }, { status: 200 });
  };
  return {
    seen,
    asked,
    reads: () => reads,
    with: {
      read: async (): Promise<AgyRead> => {
        reads += 1;
        return {
          found: {
            refreshToken: REFRESH,
            tokenType: "Bearer",
            authMethod: "consumer",
            email: "someone@example.com",
            expiry: 0,
          },
        };
      },
      confirm: async (facts: unknown) => {
        asked.push(facts);
        return true;
      },
      fetch,
    },
  };
};

beforeEach(async () => {
  fake = fakeServer();
  origin = await fake.start();
  base = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "gram-agent-login-")));
  await fs.mkdir(join(base, "data"), { recursive: true });
  await fs.mkdir(join(base, "home"), { recursive: true });
});
afterEach(async () => {
  for (const device of devices.splice(0)) await device.close();
  fake.server.closeAllConnections();
  fake.server.close();
  await fs.rm(base, { recursive: true, force: true });
});

describe("an agent's login for the server's site", () => {
  it("is sent to the import address the server names, for a workspace it listed", async () => {
    fake.state.namesAgentLogins = true;
    const device = await setUp();
    await device.signIn(origin);
    const { seen, asked, with: with_ } = fakes();
    expect(await device.sendAgentLogin(origin, "w1", "antigravity", with_)).toEqual({
      outcome: "connected",
      email: "someone@example.com",
    });
    expect(asked).toEqual([
      {
        server: "Example",
        host: new URL(origin).host,
        organisation: "Example",
        email: "someone@example.com",
      },
    ]);
    expect(seen.map((each) => each.url)).toEqual([`${origin}/agent-logins/import`]);
    expect(JSON.parse(seen[0]?.body ?? "").auth).toEqual({
      token: { refresh_token: REFRESH, token_type: "Bearer" },
      auth_method: "consumer",
    });
  });

  it("is refused, with nothing read, when the server names no such agent", async () => {
    const device = await setUp();
    await device.signIn(origin);
    const { seen, reads, with: with_ } = fakes();
    expect(await device.sendAgentLogin(origin, "w1", "antigravity", with_)).toEqual({
      outcome: "refused",
    });
    expect(reads()).toBe(0);
    expect(seen).toEqual([]);
  });

  it("is refused, with nothing read, for a workspace it didn't list or a server it isn't signed in to", async () => {
    fake.state.namesAgentLogins = true;
    const device = await setUp();
    const { seen, reads, with: with_ } = fakes();
    expect(await device.sendAgentLogin(origin, "w1", "antigravity", with_)).toEqual({
      outcome: "refused",
    });
    await device.signIn(origin);
    expect(await device.sendAgentLogin(origin, "w-other", "antigravity", with_)).toEqual({
      outcome: "refused",
    });
    expect(
      await device.sendAgentLogin("https://other.example", "w1", "antigravity", with_),
    ).toEqual({ outcome: "refused" });
    await device.signOut(origin);
    expect(await device.sendAgentLogin(origin, "w1", "antigravity", with_)).toEqual({
      outcome: "refused",
    });
    expect(reads()).toBe(0);
    expect(seen).toEqual([]);
  });
});

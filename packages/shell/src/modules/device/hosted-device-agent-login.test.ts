// The device answers a hosted site's call for an agent's login only for a server on `https:` it is
// signed in to, a workspace that server listed, and an agent its discovery names: otherwise
// `refused`, with nothing read; and it drops one whose sign-in changed before anything was sent.
// The login here is synthetic, the site's session is a fake, and the fake server, on loopback,
// answers under an `https:` name through a fetch that sends that name to it.

import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgyRead } from "./agent-login-read.ts";
import type { SiteFetch } from "./agent-login.ts";
import { browser, fakeServer } from "./hosted-fake.ts";
import { type HostedDevice, makeHostedDevice } from "./hosted-device.ts";

const NAMED = "https://hosted.test";
let fake: ReturnType<typeof fakeServer>;
let origin: string;
let base: string;
const devices: Array<HostedDevice> = [];

/** Sends what is addressed to the named origin, and only that origin, to where the fake listens. */
const toFake = (url: string) => {
  const target = new URL(url);
  if (target.origin !== NAMED) return url;
  return `${fake.local()}${target.pathname}${target.search}`;
};
const namedFetch: typeof fetch = (input, init) =>
  fetch(typeof input === "string" ? toFake(input) : input, init);
const namedBrowser = async (url: string) => {
  const first = await fetch(toFake(url), { redirect: "manual" });
  const location = first.headers.get("location");
  if (location !== null) await (await fetch(location)).text();
};

/** Starts the fake again under the `https:` name, naming agent logins and, unless told, the account. */
const onNamed = async (account = true) => {
  fake.server.close();
  fake = fakeServer();
  fake.state.namesAgentLogins = true;
  fake.state.namesAccount = account;
  origin = await fake.start(NAMED);
};

const setUp = async (named = false) => {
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
    fetch: named ? namedFetch : fetch,
    openBrowser: named ? namedBrowser : browser,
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
  let current = true;
  const fetch: SiteFetch = async (url, init) => {
    seen.push({ url, body: init.body === undefined ? "" : Buffer.from(init.body).toString() });
    return Response.json({ state: "done", outcome: "connected" }, { status: 200 });
  };
  return {
    seen,
    asked,
    reads: () => reads,
    leave: () => {
      current = false;
    },
    with: {
      current: () => current,
      there: () => current,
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
    await onNamed();
    const device = await setUp(true);
    expect(await device.signIn(origin)).toEqual({ ok: true });
    const { seen, asked, with: with_ } = fakes();
    expect(await device.sendAgentLogin(origin, "w1", "antigravity", with_)).toEqual({
      outcome: "connected",
      email: "someone@example.com",
    });
    expect(asked).toEqual([
      {
        server: "Example",
        host: "hosted.test",
        organisation: "Example",
        person: { name: "Ada Lovelace", email: "ada@example.com" },
        email: "someone@example.com",
      },
    ]);
    expect(fake.state.accountReads).toBe(1);
    expect(seen.map((each) => each.url)).toEqual([`${NAMED}/agent-logins/import`]);
    expect(JSON.parse(seen[0]?.body ?? "").auth).toEqual({
      token: { refresh_token: REFRESH, token_type: "Bearer" },
      auth_method: "consumer",
    });
  });

  it("is dropped before anything is sent when the page goes, or the sign-in ends, after the read", async () => {
    await onNamed();
    const device = await setUp(true);
    await device.signIn(origin);
    const gone = fakes();
    expect(
      await device.sendAgentLogin(origin, "w1", "antigravity", {
        ...gone.with,
        confirm: async (facts) => {
          gone.leave();
          return gone.with.confirm(facts);
        },
      }),
    ).toEqual({ outcome: "refused" });
    expect(gone.seen).toEqual([]);
    const signedOut = fakes();
    expect(
      await device.sendAgentLogin(origin, "w1", "antigravity", {
        ...signedOut.with,
        confirm: async (facts) => {
          await device.signOut(origin);
          return signedOut.with.confirm(facts);
        },
      }),
    ).toEqual({ outcome: "refused" });
    expect(signedOut.seen).toEqual([]);
  });

  it("is refused, with nothing read, from a server not on https, loopback included", async () => {
    fake.state.namesAgentLogins = true;
    fake.state.namesAccount = true;
    const device = await setUp();
    await device.signIn(origin);
    expect(origin.startsWith("http://127.0.0.1:")).toBe(true);
    const { seen, reads, with: with_ } = fakes();
    expect(await device.sendAgentLogin(origin, "w1", "antigravity", with_)).toEqual({
      outcome: "refused",
    });
    expect(reads()).toBe(0);
    expect(seen).toEqual([]);
  });

  it("is refused, with nothing read, when the server names no such agent", async () => {
    fake.server.close();
    fake = fakeServer();
    origin = await fake.start(NAMED);
    const device = await setUp(true);
    await device.signIn(origin);
    const { seen, reads, with: with_ } = fakes();
    expect(await device.sendAgentLogin(origin, "w1", "antigravity", with_)).toEqual({
      outcome: "refused",
    });
    expect(reads()).toBe(0);
    expect(seen).toEqual([]);
  });

  it("is refused, with nothing read, for a workspace it didn't list or a server it isn't signed in to", async () => {
    await onNamed();
    const device = await setUp(true);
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

  it("is refused, with nothing read, from a server that names no address for the sign-in's account", async () => {
    await onNamed(false);
    const device = await setUp(true);
    await device.signIn(origin);
    const { seen, reads, asked, with: with_ } = fakes();
    expect(await device.sendAgentLogin(origin, "w1", "antigravity", with_)).toEqual({
      outcome: "refused",
    });
    expect(fake.state.accountReads).toBe(0);
    expect([reads(), asked, seen]).toEqual([0, [], []]);
  });

  it("asks nothing and reads nothing when the server says the sign-in is someone else's, or says it unreadably", async () => {
    await onNamed();
    const device = await setUp(true);
    await device.signIn(origin);
    const answers: Array<Record<string, unknown>> = [
      { sub: "person-grace", name: "Grace Hopper", email: "grace@example.com" },
      { name: "Ada Lovelace", email: "ada@example.com" },
      { sub: "person-ada", name: "" },
      { sub: "person-ada", name: "Ada Lovelace", padding: "x".repeat(17 * 1024) },
    ];
    for (const answer of answers) {
      fake.state.account = answer;
      const { seen, reads, asked, with: with_ } = fakes();
      expect(await device.sendAgentLogin(origin, "w1", "antigravity", with_)).toEqual({
        outcome: "unavailable",
      });
      expect([reads(), asked, seen]).toEqual([0, [], []]);
    }
    expect(fake.state.accountReads).toBe(answers.length);
  });

  it("reads the account again for each call, and names the person the server names now", async () => {
    await onNamed();
    const device = await setUp(true);
    await device.signIn(origin);
    const first = fakes();
    await device.sendAgentLogin(origin, "w1", "antigravity", first.with);
    fake.state.account = { sub: "person-ada", name: "Ada King" };
    const second = fakes();
    await device.sendAgentLogin(origin, "w1", "antigravity", second.with);
    expect(fake.state.accountReads).toBe(2);
    expect(second.asked).toEqual([expect.objectContaining({ person: { name: "Ada King" } })]);
  });
});

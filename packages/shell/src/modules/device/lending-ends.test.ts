import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeviceExecEvent, HostedDiscovery } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkLendable } from "./folders.ts";
import type { GateFolder } from "./gate.ts";
import { makeGrantLedger } from "./grants.ts";
import type { TokenKeeper } from "./hosted.ts";
import { hostedSocketServer, relayProcess, type WireConnection } from "./hosted-socket.testing.ts";
import {
  deviceIdOf,
  devicePrivateKeyFrom,
  devicePublicKeyText,
  generateDeviceKey,
} from "./keys.ts";
import { connectWebSocket, LENDING_RETRY_MOST_MS, makeServerLending } from "./lending.ts";
import { makeAskLimits } from "./limits.ts";
import type { DeviceLogEntry } from "./log.ts";
import { DEVICE_SILENT_MS } from "./serve.ts";

const ORIGIN = "https://gram.example.com";
const FOLDER_ID = "f-0123456789abcdef";
const RETRY_FIRST_MS = 20;

const discovery: HostedDiscovery = {
  version: 1,
  issuer: ORIGIN,
  name: "Example",
  client_id: "gram-desktop",
  authorization_endpoint: `${ORIGIN}/oauth/authorize`,
  token_endpoint: `${ORIGIN}/oauth/token`,
  workspaces_endpoint: `${ORIGIN}/api/workspaces`,
  devices_endpoint: `${ORIGIN}/api/devices`,
  device_connect: "wss://gram.example.com/device/connect",
};

const until = (done: () => boolean, what: string) =>
  vi.waitUntil(done, { timeout: 4_000, interval: 5 }).catch(() => {
    throw new Error(`Never: ${what}`);
  });

const elapsed = () => performance.now();

let base: string;
let app: string;
let folder: GateFolder;
const after: Array<() => unknown> = [];

beforeEach(async () => {
  base = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "gram-lending-ends-")));
  const home = join(base, "home", "ada");
  app = join(home, "code", "app");
  await fs.mkdir(app, { recursive: true });
  const lent = await checkLendable(app, { home, ownFolders: [], agentHomes: [] });
  if (!lent.ok) throw new Error(lent.why);
  const { path, device, inode } = lent;
  folder = {
    path,
    device,
    inode,
    bounds: { home, ownFolders: [], agentHomes: [] },
    label: "app",
  };
});
afterEach(async () => {
  for (const each of after.splice(0).toReversed()) await each();
  vi.useRealTimers();
  await fs.rm(base, { recursive: true, force: true });
});

/** A device lending one folder to a server over real sockets. */
const lend = async (
  options: {
    readonly answers?: "yes-once-withdrawn";
    readonly random?: number;
    readonly retryFirstMs?: number;
    /** Each dial fails before it is sent. */
    readonly unanswered?: true;
  } = {},
) => {
  const server = await hostedSocketServer();
  after.push(server.close);
  const relay = await relayProcess(server.port);
  after.push(relay.crash);
  const route = { port: server.port };
  const key = devicePrivateKeyFrom(generateDeviceKey().privateKeyPem);
  const grants = makeGrantLedger(key, () => Date.now());
  const fresh: TokenKeeper["fresh"] = async () => ({
    ok: true,
    token: {
      accessToken: "token",
      tokenType: "DPoP",
      expiresAt: elapsed() + 600_000,
      subject: "person-ada",
    },
  });
  const keeper: TokenKeeper = {
    subject: "person-ada",
    nonce: {},
    signedOut: () => false,
    signOut: async () => undefined,
    unsaved: () => false,
    settle: async () => undefined,
    holds: () => false,
    token: fresh,
    fresh,
  };
  const said: Array<string> = [];
  const logged: Array<DeviceLogEntry> = [];
  const asks: Array<string> = [];
  const dialledAt: Array<number> = [];
  const scope = await Effect.runPromise(Scope.make());
  after.push(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  const lending = await Effect.runPromise(
    makeServerLending({
      origin: ORIGIN,
      discovery,
      key,
      deviceId: deviceIdOf(devicePublicKeyText(key)),
      platform: "linux",
      personId: "person-ada",
      keeper,
      grants,
      limits: makeAskLimits(elapsed),
      workspaces: () => [
        { id: "w1", folders: new Map([[FOLDER_ID, folder]]), capabilities: ["read", "exec"] },
      ],
      present: () => true,
      ask: ({ approval, hash }, withdrawn) => {
        asks.push(approval.command);
        if (options.answers !== "yes-once-withdrawn")
          return Promise.resolve({ allowed: true, hash });
        return new Promise((resolve) => {
          withdrawn.addEventListener("abort", () => resolve({ allowed: true, hash }));
        });
      },
      environment: () => ({ env: { PATH: process.env.PATH ?? "/bin" }, secrets: [] }),
      log: async (entry) => void logged.push(entry),
      now: () => Date.now(),
      elapsed,
      retryFirstMs: options.retryFirstMs ?? RETRY_FIRST_MS,
      random: () => options.random ?? 0,
      connect: (url, headers) => {
        dialledAt.push(performance.now());
        if (options.unanswered === true) return Effect.die(new Error("no way there"));
        return connectWebSocket(new URL(`ws://127.0.0.1:${route.port}${url.pathname}`), headers);
      },
      onConnection: (_workspace, state) => said.push(state),
    }).pipe(Scope.provide(scope)),
  );
  const run = (connection: WireConnection, command: string) => {
    const events: Array<DeviceExecEvent> = [];
    const over = Effect.runPromise(
      Effect.gen(function* () {
        const rpc = yield* connection.client;
        yield* rpc["device.exec"]({
          requestId: "r1",
          grant: grants.mint({ origin: ORIGIN, workspace: "w1", thread: "t1" }),
          thread: { id: "t1", title: "Fix the build" },
          actor: { id: "person-ada", name: "Ada" },
          folderId: FOLDER_ID,
          command,
        }).pipe(Stream.runForEach((event) => Effect.sync(() => events.push(event))));
      }).pipe(Effect.scoped),
    ).catch(() => undefined);
    return { events, over };
  };
  return { lending, server, relay, route, said, logged, asks, dialledAt, run };
};

type Lent = Awaited<ReturnType<typeof lend>>;

const hello = (connection: WireConnection) =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* (yield* connection.client)["device.hello"]();
    }).pipe(Effect.scoped),
  );

const ENDS: ReadonlyArray<{
  readonly how: string;
  readonly end: (lent: Lent) => void | Promise<void>;
  readonly relayed?: true;
  readonly silent?: true;
}> = [
  { how: "closes with a code", end: ({ server }) => server.connections[0]!.close(1012) },
  { how: "closes without a code", end: ({ server }) => server.connections[0]!.close() },
  { how: "resets", end: ({ server }) => server.connections[0]!.reset() },
  { how: "cuts without a word", end: ({ server }) => server.connections[0]!.cut() },
  {
    how: "crashes",
    relayed: true,
    end: ({ server, relay, route }) => {
      route.port = server.port;
      relay.crash();
    },
  },
  {
    how: "falls silent",
    silent: true,
    end: async ({ server, said }) => {
      server.connections[0]!.goSilent();
      // Step by step: a frame still on its way starts the wait anew.
      await vi.waitUntil(() => vi.advanceTimersByTime(DEVICE_SILENT_MS / 5) && said.length > 1, {
        timeout: 4_000,
        interval: 100,
      });
    },
  },
];

const connectedOnce = async (
  { relayed, silent }: (typeof ENDS)[number],
  options?: Parameters<typeof lend>[0],
) => {
  // Only the clock: the sockets, and the one-second checks of it, go on in real time.
  if (silent === true) vi.useFakeTimers({ toFake: ["performance"] });
  const lent = await lend(options);
  if (relayed === true) lent.route.port = lent.relay.port;
  lent.lending.sync();
  await until(() => lent.said.length === 1, "the connection");
  return lent;
};

/** One end and one dial, on which nothing comes but the answer to what is asked there. */
const comesBackOnce = async ({ server, said, dialledAt }: Lent) => {
  await until(() => said.length === 3, "the next connection");
  expect(said).toEqual(["connected", "closed", "connected"]);
  const next = server.connections[1]!;
  expect(await hello(next)).toMatchObject({ folders: [{ id: FOLDER_ID }] });
  expect(next.heard).toHaveLength(1);
  expect(dialledAt).toHaveLength(2);
};

describe.skipIf(process.platform === "win32")("how a lent device's connection can end", () => {
  it.each(ENDS)("dials again once when the server $how", async (ending) => {
    const lent = await connectedOnce(ending);
    await hello(lent.server.connections[0]!);
    await ending.end(lent);
    await comesBackOnce(lent);
  });

  it.each(ENDS)("stops the command under way when the server $how", async (ending) => {
    const lent = await connectedOnce(ending);
    const command = "echo $$ >> ran; exec sleep 60";
    const { events, over } = lent.run(lent.server.connections[0]!, command);
    await vi.waitUntil(
      async () => (await fs.readFile(join(app, "ran"), "utf8").catch(() => "")).endsWith("\n"),
      { timeout: 4_000, interval: 5 },
    );
    await until(() => events.length === 2, "word of its start");
    await ending.end(lent);
    await comesBackOnce(lent);
    const pids = (await fs.readFile(join(app, "ran"), "utf8")).trim().split("\n");
    expect(pids).toHaveLength(1);
    await until(() => {
      try {
        process.kill(Number(pids[0]), 0);
        return false;
      } catch {
        return true;
      }
    }, "the command's end");
    expect(lent.asks).toHaveLength(1);
    if (ending.silent === true) lent.server.close();
    await over;
    expect(events.map(({ kind }) => kind)).toEqual(["asked", "started"]);
  });

  it.each(ENDS)("takes an open ask back as away when the server $how", async (ending) => {
    // The person says yes just as the ask is taken off their screen.
    const lent = await connectedOnce(ending, { answers: "yes-once-withdrawn" });
    const { events, over } = lent.run(lent.server.connections[0]!, "touch ran");
    await until(() => lent.asks.length === 1 && events.length === 1, "the ask");
    await ending.end(lent);
    await comesBackOnce(lent);
    expect(lent.logged).toMatchObject([{ what: "touch ran", answer: "away" }]);
    expect(lent.asks).toHaveLength(1);
    await expect(fs.stat(join(app, "ran"))).rejects.toThrow("ENOENT");
    if (ending.silent === true) lent.server.close();
    await over;
    expect(events).toEqual([{ kind: "asked" }]);
  });

  it.each([401, 403, 404, 503])(
    "dials again after a %i, waiting longer each time, and is connected only once taken",
    async (status) => {
      const lent = await lend();
      const { server, said, dialledAt } = lent;
      server.state.refuse = status;
      lent.lending.sync();
      await until(() => dialledAt.length === 4, "a fourth dial");
      expect(said).toEqual([]);
      const waits = dialledAt.slice(1).map((at, index) => at - dialledAt[index]!);
      for (const [index, wait] of waits.entries())
        expect(wait).toBeGreaterThanOrEqual(RETRY_FIRST_MS * 2 ** index - 1);
      server.state.refuse = undefined;
      await until(() => said.length === 1, "the connection");
      expect(said).toEqual(["connected"]);
      expect(server.connections).toHaveLength(1);
    },
  );

  it.each([
    { random: 0, waits: 1_000 },
    { random: 0.5, waits: 1_500 },
  ])("draws a wait out at random: $random gives $waits ms", async ({ random, waits }) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const { lending, dialledAt } = await lend({ random, retryFirstMs: 1_000, unanswered: true });
    lending.sync();
    await until(() => dialledAt.length === 1, "a dial");
    await vi.advanceTimersByTimeAsync(waits);
    expect(dialledAt).toHaveLength(2);
    expect(dialledAt[1]! - dialledAt[0]!).toBe(waits);
  });

  it("never waits longer than the most", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const { lending, dialledAt } = await lend({
      random: 0.9,
      retryFirstMs: LENDING_RETRY_MOST_MS,
      unanswered: true,
    });
    lending.sync();
    await until(() => dialledAt.length === 1, "a dial");
    await vi.advanceTimersByTimeAsync(LENDING_RETRY_MOST_MS);
    expect(dialledAt).toHaveLength(2);
  });
});

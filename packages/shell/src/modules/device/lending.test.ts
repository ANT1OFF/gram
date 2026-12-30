import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEVICE_ID_HEADER,
  DEVICE_NONCE_HEADER,
  DEVICE_SIGNATURE_HEADER,
  DEVICE_TIME_HEADER,
  type DeviceExecEvent,
  type HostedDiscovery,
} from "@gram/contracts";
import { DeviceRpcs } from "@gram/contracts/host";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AllowedBeforehand } from "./beforehand.ts";
import { checkLendable } from "./folders.ts";
import type { AskAnswer, AskRequest, GateFolder } from "./gate.ts";
import { makeGrantLedger } from "./grants.ts";
import type { HostedToken, TokenFor, TokenKeeper } from "./hosted.ts";
import {
  deviceDialHolds,
  deviceIdOf,
  devicePrivateKeyFrom,
  devicePublicKeyText,
  generateDeviceKey,
  hashAccessToken,
} from "./keys.ts";
import { type LentWorkspace, makeServerLending } from "./lending.ts";
import { makeAskLimits } from "./limits.ts";
import type { DeviceLogEntry } from "./log.ts";
import { DEVICE_SILENT_MS } from "./serve.ts";

const ORIGIN = "https://gram.example.com";
const FOLDER_ID = "f-0123456789abcdef";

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

/** Two sockets joined back to back; `close` ends both directions, as a dropped connection does. */
const socketPair = () =>
  Effect.gen(function* () {
    const ends: Array<TransformStreamDefaultController<Uint8Array>> = [];
    let dead = false;
    const pipe = () =>
      new TransformStream<Uint8Array, Uint8Array>({
        start: (controller) => {
          ends.push(controller);
        },
        transform: (chunk, controller) => {
          if (!dead) controller.enqueue(chunk);
        },
      });
    const there = pipe();
    const back = pipe();
    const device = yield* Socket.fromTransformStream(
      Effect.succeed({ readable: there.readable, writable: back.writable }),
    );
    const server = yield* Socket.fromTransformStream(
      Effect.succeed({ readable: back.readable, writable: there.writable }),
    );
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      for (const end of ends) end.terminate();
    };
    /** Nothing passes any more, and neither end is told. */
    const goDead = () => {
      dead = true;
    };
    return { device, server, close, closed: () => closed, goDead };
  });

/** A keeper whose tokens last as long as the test says. */
const fakeKeeper = (lastsMs: { value: number }, elapsed: () => number) => {
  let count = 0;
  let signedOut = false;
  const asked: Array<string> = [];
  const keeper: TokenKeeper = {
    subject: "person-ada",
    nonce: {},
    signedOut: () => signedOut,
    signOut: async () => {
      signedOut = true;
    },
    unsaved: () => false,
    settle: async () => undefined,
    holds: () => false,
    token: async (scope) => keeper.fresh(scope),
    fresh: async (scope): Promise<TokenFor> => {
      asked.push(scope);
      if (signedOut) return { ok: false, why: "Signed out.", signedOut: true };
      count += 1;
      const token: HostedToken = {
        accessToken: `token-${count}`,
        tokenType: "DPoP",
        expiresAt: elapsed() + lastsMs.value,
        subject: "person-ada",
      };
      return { ok: true, token };
    },
  };
  return { keeper, asked, signOut: () => void keeper.signOut() };
};

let base: string;
let folder: GateFolder;

beforeEach(async () => {
  base = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "gram-lending-")));
  const home = join(base, "home", "ada");
  const app = join(home, "code", "app");
  await fs.mkdir(app, { recursive: true });
  await fs.writeFile(join(app, "README.md"), "hello");
  const lent = await checkLendable(app, { home, ownFolders: [], agentHomes: [] });
  if (!lent.ok) throw new Error(lent.why);
  folder = {
    path: lent.path,
    device: lent.device,
    inode: lent.inode,
    bounds: { home, ownFolders: [], agentHomes: [] },
    label: "app",
  };
});
afterEach(async () => {
  vi.useRealTimers();
  await fs.rm(base, { recursive: true, force: true });
});

const until = (done: () => boolean, what: string) =>
  vi.waitUntil(done, { timeout: 2_000, interval: 5 }).catch(() => {
    throw new Error(`Never: ${what}`);
  });

/** The device lending to a fake control plane, which takes each dial as the device makes it. */
const setUp = async (
  options: {
    lastsMs?: number;
    dialFails?: boolean;
    retryFirstMs?: number;
    beforehand?: AllowedBeforehand;
  } = {},
) => {
  const key = devicePrivateKeyFrom(generateDeviceKey().privateKeyPem);
  const deviceId = deviceIdOf(devicePublicKeyText(key));
  const start = performance.now();
  const elapsed = () => performance.now() - start;
  const lasts = { value: options.lastsMs ?? 600_000 };
  const tokens = fakeKeeper(lasts, elapsed);
  const grants = makeGrantLedger(key, () => Date.now());
  const limits = makeAskLimits(elapsed);
  const state = {
    present: true,
    unlocked: true,
    awake: true,
    workspaces: [
      { id: "w1", folders: new Map([[FOLDER_ID, folder]]), capabilities: ["read", "exec"] },
    ] as Array<LentWorkspace>,
    answer: (request: AskRequest, _withdrawn: AbortSignal): Promise<AskAnswer> =>
      Promise.resolve({ allowed: true, hash: request.hash }),
  };
  const dials: Array<{
    url: URL;
    headers: Readonly<Record<string, string>>;
    pair: Effect.Success<ReturnType<typeof socketPair>>;
  }> = [];
  const connections: Array<string> = [];
  const logged: Array<DeviceLogEntry> = [];
  const using: Array<AbortController> = [];
  const scope = await Effect.runPromise(Scope.make());
  const lending = await Effect.runPromise(
    makeServerLending({
      origin: ORIGIN,
      discovery,
      key,
      deviceId,
      platform: "linux",
      personId: "person-ada",
      keeper: tokens.keeper,
      grants,
      limits,
      workspaces: () => state.workspaces,
      present: () => state.present && state.unlocked,
      unlocked: () => state.unlocked,
      awake: () => state.awake,
      ...(options.beforehand === undefined ? {} : { beforehand: options.beforehand }),
      machineName: `Studio ${"o".repeat(80)}`,
      appHost: {
        lent: () => new Map(),
        open: async () => {
          const over = new AbortController();
          using.push(over);
          return {
            act: async () => ({ kind: "seen", title: "Budget", text: "" }),
            end: () => over.abort("ended"),
            over: over.signal,
          };
        },
      },
      ask: (request, withdrawn) => state.answer(request, withdrawn),
      environment: () => ({ env: { PATH: process.env.PATH ?? "/bin" }, secrets: [] }),
      log: async (entry) => void logged.push(entry),
      now: () => Date.now(),
      elapsed,
      retryFirstMs: options.retryFirstMs ?? 20,
      connect: (url, headers) =>
        Effect.gen(function* () {
          const pair = yield* socketPair();
          dials.push({ url, headers, pair });
          if (options.dialFails === true) return yield* Effect.die(new Error("refused"));
          return pair.device;
        }),
      onConnection: (workspace, change) => connections.push(`${workspace} ${change}`),
    }).pipe(Scope.provide(scope)),
  );
  /** The control plane's client on the latest dial. */
  const client = () =>
    Effect.gen(function* () {
      const dial = dials.at(-1);
      if (dial === undefined) throw new Error("No dial");
      const protocol = yield* RpcClient.makeProtocolSocket({
        retryPolicy: Schedule.recurs(0),
      }).pipe(
        Effect.provideService(Socket.Socket, dial.pair.server),
        Effect.provide(RpcSerialization.layerNdjson),
      );
      return yield* RpcClient.make(DeviceRpcs).pipe(
        Effect.provideService(RpcClient.Protocol, protocol),
      );
    });
  const request = (requestId: string, thread = "t1") => ({
    requestId,
    grant: grants.mint({ origin: ORIGIN, workspace: "w1", thread }),
    thread: { id: thread, title: "Fix the build" },
    actor: { id: "person-ada", name: "Ada" },
    folderId: FOLDER_ID,
  });
  const close = () => Effect.runPromise(Scope.close(scope, Exit.void));
  return {
    lending,
    state,
    dials,
    client,
    request,
    tokens,
    grants,
    limits,
    lasts,
    connections,
    logged,
    using,
    close,
    deviceId,
    key,
  };
};

describe.skipIf(process.platform === "win32")("lending to a hosted server", () => {
  it("stays connected while the person is away only where they allowed a folder for that, until the machine sleeps", async () => {
    let allowed = true;
    const { lending, state, dials, client, request, close } = await setUp({
      beforehand: {
        any: (workspace) => allowed && workspace === "w1",
        allow: async () => ({ ended: new AbortController().signal, release: () => undefined }),
      },
    });
    state.answer = () => new Promise(() => undefined);
    const [w1] = state.workspaces;
    state.workspaces = [{ ...w1!, id: "w2" }, w1!];
    lending.sync();
    await until(() => dials.length === 2, "two dials");
    expect(dials[1]!.url.href).toContain("workspace=w1");
    await Effect.runPromise(
      Effect.gen(function* () {
        const rpc = yield* client();
        expect(yield* rpc["device.hello"]()).toMatchObject({
          standing: true,
          anyThread: true,
          waits: true,
          // As much as a hello may hold: a longer one would fail it whole.
          name: `Studio ${"o".repeat(57)}`,
        });
        const { grant: _, ...withoutGrant } = request("r1");
        const asked = yield* rpc["device.files.read"]({
          ...request("r2"),
          path: "README.md",
          maxBytes: 10,
        }).pipe(Effect.forkScoped);
        yield* Effect.sleep(50);
        state.present = false;
        lending.sync();
        expect(yield* Fiber.join(asked)).toEqual({ kind: "refused", why: "away" });
        expect(
          yield* rpc["device.files.read"]({
            ...withoutGrant,
            standing: true,
            path: "README.md",
            maxBytes: 10,
          }),
        ).toMatchObject({ kind: "read", standing: true });
        yield* Effect.promise(() => until(() => lending.running().length === 1, "a hang-up"));
        expect(lending.running()).toEqual(["w1"]);
      }).pipe(Effect.scoped),
    );
    state.awake = false;
    lending.sync();
    await until(() => lending.running().length === 0, "a hang-up as it sleeps");
    state.awake = true;
    lending.sync();
    await until(() => lending.running().length === 1, "a dial once it is awake");
    allowed = false;
    lending.sync();
    await until(() => lending.running().length === 0, "a hang-up once nothing is allowed");
    await close();
  });

  it("dials each lent workspace with signed headers, and serves its requests", async () => {
    const { lending, dials, client, request, close, deviceId, key } = await setUp();
    lending.sync();
    await until(() => dials.length === 1, "a dial");
    const dial = dials[0];
    expect(dial?.url.href).toBe("wss://gram.example.com/device/connect?workspace=w1");
    const headers = dial?.headers ?? {};
    expect(headers.authorization).toBe("DPoP token-1");
    expect(
      deviceDialHolds(
        (await import("node:crypto")).createPublicKey(key),
        {
          origin: ORIGIN,
          path: "/device/connect",
          workspace: "w1",
          subject: "person-ada",
          deviceId,
          tokenHash: hashAccessToken("token-1"),
          time: Number(headers[DEVICE_TIME_HEADER]),
          nonce: headers[DEVICE_NONCE_HEADER] ?? "",
        },
        headers[DEVICE_SIGNATURE_HEADER] ?? "",
        Date.now(),
      ),
    ).toBe(true);
    expect(headers[DEVICE_ID_HEADER]).toBe(deviceId);
    await Effect.runPromise(
      Effect.gen(function* () {
        const rpc = yield* client();
        const hello = yield* rpc["device.hello"]();
        expect(hello.folders).toEqual([{ id: FOLDER_ID, label: "app" }]);
        const events = yield* rpc["device.exec"]({ ...request("r1"), command: "echo lent" }).pipe(
          Stream.runCollect,
        );
        expect(
          [...events]
            .filter((event: DeviceExecEvent) => event.kind === "output")
            .map((event) => (event.kind === "output" ? event.text : "")),
        ).toEqual(["lent\n"]);
      }).pipe(Effect.scoped),
    );
    expect(lending.running()).toEqual(["w1"]);
    await close();
    expect(lending.running()).toEqual([]);
    lending.sync();
    expect(lending.running()).toEqual([]);
  });

  it("hangs up when the person steps away, refusing what waited on them, and takes back grants", async () => {
    const { lending, state, dials, client, request, grants, close } = await setUp();
    state.answer = () => new Promise(() => undefined);
    lending.sync();
    await until(() => dials.length === 1, "a dial");
    const answer = Effect.runPromise(
      Effect.gen(function* () {
        const rpc = yield* client();
        return yield* rpc["device.files.read"]({
          ...request("r1"),
          path: "README.md",
          maxBytes: 10,
        });
      }).pipe(Effect.scoped),
    ).catch((error: unknown) => ({ failed: String(error) }));
    await new Promise((later) => setTimeout(later, 50));
    expect(grants.size()).toBe(1);
    state.present = false;
    lending.sync();
    await until(() => lending.running().length === 0, "the connection ends");
    expect(grants.size()).toBe(0);
    // The control plane sees the request end: refused as away, or the connection gone.
    const ended = await answer;
    expect(ended).not.toEqual({ kind: "read" });
    expect(dials).toHaveLength(1);
    await close();
  });

  it("stays through a still mouse while a thread uses an app, for that alone, and not a lock", async () => {
    const { lending, state, dials, client, request, using, close } = await setUp();
    const appId = "a-0123456789abcdef";
    const identity = "com.apple.iWork.Numbers";
    state.workspaces = [
      {
        id: "w1",
        folders: new Map([[FOLDER_ID, folder]]),
        capabilities: ["read", "exec"],
        apps: new Map([[appId, { label: "Numbers", identity }]]),
      },
    ];
    lending.sync();
    await until(() => dials.length === 1, "a dial");
    await Effect.runPromise(
      Effect.gen(function* () {
        const rpc = yield* client();
        const { folderId, ...by } = request("r1");
        const open = { kind: "open", task: { apps: [appId] } } as const;
        expect(yield* rpc["device.app"]({ ...by, appId, action: open })).toMatchObject({
          kind: "seen",
        });
        state.present = false;
        lending.sync();
        const look = { ...by, requestId: "r2", appId, action: { kind: "look" } as const };
        expect(yield* rpc["device.app"](look)).toMatchObject({ kind: "seen" });
        expect(
          yield* rpc["device.files.read"]({
            ...request("r3"),
            folderId,
            path: "README.md",
            maxBytes: 10,
          }),
        ).toEqual({ kind: "refused", why: "away" });
      }).pipe(Effect.scoped, Effect.ensuring(Effect.sync(() => (state.unlocked = false)))),
    );
    lending.sync();
    await until(() => lending.running().length === 0, "the connection ends");
    expect(using[0]?.signal.aborted).toBe(true);
    await close();
  });

  it("closes the app once locked, where a folder allowed for when away keeps the connection", async () => {
    const { lending, state, dials, client, request, using, close } = await setUp({
      beforehand: {
        any: () => true,
        allow: async () => ({ ended: new AbortController().signal, release: () => undefined }),
      },
    });
    const appId = "a-0123456789abcdef";
    const apps = new Map([[appId, { label: "Notes", identity: "com.apple.Notes" }]]);
    state.workspaces = state.workspaces.map((workspace) => ({ ...workspace, apps }));
    lending.sync();
    await until(() => dials.length === 1, "a dial");
    await Effect.runPromise(
      Effect.gen(function* () {
        const rpc = yield* client();
        const { folderId: _, ...by } = request("r1");
        const open = { kind: "open", task: { apps: [appId] } } as const;
        expect(yield* rpc["device.app"]({ ...by, appId, action: open })).toMatchObject({
          kind: "seen",
        });
        state.present = false;
        lending.sync();
        expect(using[0]?.signal.aborted).toBe(false);
        state.unlocked = false;
        lending.sync();
        expect(using[0]?.signal.aborted).toBe(true);
        expect(lending.running()).toEqual(["w1"]);
      }).pipe(Effect.scoped),
    );
    await close();
  });

  it("stops a command under way once the mouse is still, and leaves the app open", async () => {
    const { lending, state, dials, client, request, close } = await setUp();
    const appId = "a-0123456789abcdef";
    const apps = new Map([[appId, { label: "Notes", identity: "com.apple.Notes" }]]);
    state.workspaces = state.workspaces.map((workspace) => ({ ...workspace, apps }));
    lending.sync();
    await until(() => dials.length === 1, "a dial");
    await Effect.runPromise(
      Effect.gen(function* () {
        const rpc = yield* client();
        const { folderId: _, ...by } = request("r1");
        const open = { kind: "open", task: { apps: [appId] } } as const;
        yield* rpc["device.app"]({ ...by, appId, action: open });
        const events: Array<DeviceExecEvent> = [];
        const command = yield* rpc["device.exec"]({
          ...request("r2"),
          command: "sleep 20; echo ran",
        }).pipe(
          Stream.runForEach((event) => Effect.sync(() => void events.push(event))),
          Effect.forkScoped,
        );
        yield* Effect.promise(() =>
          until(() => events.some(({ kind }) => kind === "started"), "the command starts"),
        );
        state.present = false;
        lending.sync();
        yield* Fiber.join(command);
        expect(events.some(({ kind }) => kind === "output")).toBe(false);
        expect(events.at(-1)?.kind).toBe("exit");
        const look = { kind: "look" } as const;
        expect(
          yield* rpc["device.app"]({ ...by, requestId: "r3", appId, action: look }),
        ).toMatchObject({ kind: "seen" });
      }).pipe(Effect.scoped),
    );
    await close();
  });

  it("hangs up once a thread is done with the app, when the person is away by then", async () => {
    const { lending, state, dials, client, request, close } = await setUp();
    const appId = "a-0123456789abcdef";
    const apps = new Map([[appId, { label: "Notes", identity: "com.apple.Notes" }]]);
    state.workspaces = [{ id: "w1", folders: new Map(), capabilities: ["read", "exec"], apps }];
    lending.sync();
    await until(() => dials.length === 1, "a dial");
    await Effect.runPromise(
      Effect.gen(function* () {
        const rpc = yield* client();
        const { folderId: _, ...by } = request("r1");
        yield* rpc["device.app"]({
          ...by,
          appId,
          action: { kind: "open", task: { apps: [appId] } },
        });
        state.present = false;
        lending.sync();
        expect(lending.running()).toEqual(["w1"]);
        yield* rpc["device.app"]({ ...by, requestId: "r2", appId, action: { kind: "close" } });
        yield* Effect.promise(() =>
          until(() => lending.running().length === 0, "the connection ends"),
        );
      }).pipe(Effect.scoped),
    );
    await close();
  });

  it("dials again at once when the person opens the workspace, and only what it lends", async () => {
    const { lending, dials, close } = await setUp({ dialFails: true, retryFirstMs: 60_000 });
    lending.sync();
    await until(() => dials.length === 1, "a dial");
    lending.dialSoon("w2");
    lending.dialSoon("w1");
    await until(() => dials.length === 2, "the dial the person's visit asked for");
    expect(lending.running()).toEqual(["w1"]);
    await close();
    lending.dialSoon("w1");
    expect(dials).toHaveLength(2);
  });

  it("closes the connection itself at the token's end, then dials again with a new one", async () => {
    const { lending, dials, connections, close } = await setUp({ lastsMs: 150 });
    lending.sync();
    await until(() => dials.length >= 2, "a second dial");
    expect(connections.slice(0, 2)).toEqual(["w1 connected", "w1 closed"]);
    expect(dials[1]?.headers.authorization).toBe("DPoP token-2");
    expect(dials[0]?.headers[DEVICE_NONCE_HEADER]).not.toBe(dials[1]?.headers[DEVICE_NONCE_HEADER]);
    await close();
  });

  it("dials again by itself once a connection falls silent, ending what waited on the person", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const { lending, state, dials, client, request, connections, logged, close } = await setUp();
    let asks = 0;
    // The person says yes just as the ask is taken off their screen.
    state.answer = ({ hash }, withdrawn) => {
      asks += 1;
      return new Promise((resolve) => {
        withdrawn.addEventListener("abort", () => resolve({ allowed: true, hash }));
      });
    };
    lending.sync();
    await until(() => dials.length === 1, "a dial");
    const events: Array<DeviceExecEvent> = [];
    const asked = Effect.runPromise(
      Effect.gen(function* () {
        const rpc = yield* client();
        yield* rpc["device.exec"]({ ...request("r1"), command: "ls" }).pipe(
          Stream.runForEach((event) => Effect.sync(() => events.push(event))),
        );
      }).pipe(Effect.scoped),
    ).catch(() => undefined);
    await until(() => asks === 1, "the ask");
    dials[0]!.pair.goDead();
    await vi.advanceTimersByTimeAsync(DEVICE_SILENT_MS - 5_000);
    expect(connections).toEqual(["w1 connected"]);
    expect(logged).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_000);
    await until(() => dials.length === 2, "the next dial");
    expect(connections).toEqual(["w1 connected", "w1 closed", "w1 connected"]);
    expect(logged).toMatchObject([{ what: "ls", answer: "away" }]);
    dials[0]!.pair.close();
    await asked;
    expect(events).toEqual([{ kind: "asked" }]);
    await close();
  });

  it("keeps the connection past the first token's end when the server renews it", async () => {
    const { lending, dials, client, lasts, connections, close } = await setUp({ lastsMs: 300 });
    lending.sync();
    await until(() => dials.length === 1, "a dial");
    lasts.value = 600_000;
    await Effect.runPromise(
      Effect.gen(function* () {
        const rpc = yield* client();
        yield* rpc["device.token"]();
        yield* Effect.promise(() => new Promise((later) => setTimeout(later, 500)));
      }).pipe(Effect.scoped),
    );
    expect(connections).toEqual(["w1 connected"]);
    expect(dials).toHaveLength(1);
    await close();
  });

  it("refuses what waits on the person as paused when the server is paused", async () => {
    const { lending, state, dials, client, request, close } = await setUp();
    state.answer = () => new Promise(() => undefined);
    lending.sync();
    await until(() => dials.length === 1, "a dial");
    const events: Array<DeviceExecEvent> = [];
    const asked = Effect.runPromise(
      Effect.gen(function* () {
        const rpc = yield* client();
        yield* rpc["device.exec"]({ ...request("r1"), command: "ls" }).pipe(
          Stream.runForEach((event) => Effect.sync(() => events.push(event))),
        );
      }).pipe(Effect.scoped),
    ).catch(() => undefined);
    await until(() => events.length > 0, "the ask");
    await lending.stop("paused");
    await until(() => events.length > 1, "the refusal");
    expect(events.at(-1)).toEqual({ kind: "refused", why: "paused" });
    await asked;
    await close();
  });

  it("stops dialling when the sign-in has ended", async () => {
    const { lending, dials, tokens, close } = await setUp({ lastsMs: 100 });
    lending.sync();
    await until(() => dials.length === 1, "a dial");
    tokens.signOut();
    await until(() => lending.running().length === 0, "lending ends");
    expect(dials).toHaveLength(1);
    await close();
  });

  it("dials again at once when lent again while the last connection was still hanging up", async () => {
    const { lending, state, dials, close } = await setUp();
    lending.sync();
    await until(() => dials.length === 1, "a dial");
    state.present = false;
    lending.sync();
    state.present = true;
    lending.sync();
    await until(() => dials.length === 2, "a dial after the hang-up");
    await new Promise((later) => setTimeout(later, 100));
    expect(lending.running()).toEqual(["w1"]);
    await close();
  });

  it("refuses on a live connection once the person is away, before any hang-up", async () => {
    const { lending, state, dials, client, request, close } = await setUp();
    lending.sync();
    await until(() => dials.length === 1, "a dial");
    state.present = false;
    const events = await Effect.runPromise(
      Effect.gen(function* () {
        const rpc = yield* client();
        return yield* rpc["device.exec"]({ ...request("r1"), command: "echo no" }).pipe(
          Stream.runCollect,
        );
      }).pipe(Effect.scoped),
    );
    expect([...events]).toEqual([{ kind: "refused", why: "away" }]);
    await close();
  });

  it("names a pause as a pause, and takes nothing new while hanging up", async () => {
    const { lending, state, dials, client, request, close, grants } = await setUp();
    state.answer = async () => ({ allowed: false });
    lending.sync();
    await until(() => dials.length === 1, "a dial");
    const answers = await Effect.runPromise(
      Effect.gen(function* () {
        const rpc = yield* client();
        const all: Array<ReadonlyArray<DeviceExecEvent>> = [];
        for (const id of ["a", "b", "c", "d"])
          all.push([
            ...(yield* rpc["device.exec"]({ ...request(id), command: "ls" }).pipe(
              Stream.runCollect,
            )),
          ]);
        return all;
      }).pipe(Effect.scoped),
    );
    expect(answers[3]).toEqual([{ kind: "refused", why: "paused" }]);
    const stopping = lending.stop("away");
    expect(grants.size()).toBe(0);
    await stopping;
    await close();
  });

  it("stays stopped after a stop, until the next sync", async () => {
    const { lending, dials, close } = await setUp();
    lending.sync();
    await until(() => dials.length === 1, "a dial");
    await lending.stop("away");
    await new Promise((later) => setTimeout(later, 100));
    expect(dials).toHaveLength(1);
    expect(lending.running()).toEqual([]);
    lending.sync();
    await until(() => dials.length === 2, "a dial after sync");
    await close();
  });

  it("dials again to say so when what is lent changed, and only then", async () => {
    const { lending, state, dials, client, close } = await setUp();
    lending.sync();
    const hello = () =>
      Effect.runPromise(
        Effect.gen(function* () {
          return yield* (yield* client())["device.hello"]();
        }).pipe(Effect.scoped),
      );
    await until(() => dials.length === 1, "a dial");
    expect(await hello()).not.toHaveProperty("apps");
    lending.sync();
    expect(lending.running()).toEqual(["w1"]);
    expect(dials).toHaveLength(1);
    const app = { label: "Numbers", identity: "com.apple.iWork.Numbers" };
    state.workspaces = state.workspaces.map((workspace) => ({
      ...workspace,
      apps: new Map([["a-0123456789abcdef", app]]),
    }));
    lending.sync();
    await until(() => dials.length === 2, "a dial that names the app");
    expect(await hello()).toMatchObject({
      apps: [{ id: "a-0123456789abcdef", label: "Numbers" }],
      appTasks: true,
    });
    await close();
  });

  it("waits longer after each dial that fails", async () => {
    const { lending, dials, close } = await setUp({ dialFails: true });
    lending.sync();
    await new Promise((later) => setTimeout(later, 330));
    // 20, 40, 80, 160 ms apart: five dials at most in that time, not one per tick.
    expect(dials.length).toBeGreaterThanOrEqual(3);
    expect(dials.length).toBeLessThanOrEqual(5);
    await close();
  });
});

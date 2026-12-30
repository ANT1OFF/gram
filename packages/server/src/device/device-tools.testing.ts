import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from "node:crypto";
import {
  DEVICE_GRANT_TTL_MS,
  type DeviceExecEvent,
  type DeviceHello,
  type DeviceNoGrant,
  DeviceId,
  type SignedTurnGrant,
  type ThreadId,
  type TurnGrant,
  turnGrantBytes,
} from "@gram/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { AppToolRegistry } from "../app-tools/registry.ts";
import type { SinkRecord } from "../embedding/event-sink.ts";
import { ActingPerson } from "../embedding/person.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl, type FakeSession } from "../runtime/fake-agent.ts";
import { waitFor } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { makeDeviceAsksInChat } from "./asks-in-chat.ts";
import type { DeviceClient, DeviceSummary, LastingConnection, OnlineDevice } from "./devices.ts";
import { DEVICE_LIST_FILES, deviceTools } from "./tools.ts";
import { makeDeviceTurns } from "./turns.ts";

export const ORIGIN = "https://gram.example.com";
export const WORKSPACE = "w1";
export const ADA = { id: "u-ada", name: "Ada", role: "member" as const };
export const BO = { id: "u-bo", name: "Bo", role: "member" as const };
export const FOLDER = { id: "f-0123456789abcdef", label: "site" };
export const NUMBERS = { id: "a-0123456789abcdef", label: "Numbers" };

export const deviceKey = () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const x = publicKey.export({ format: "jwk" }).x as string;
  const id = DeviceId.make(
    `d-${createHash("sha256").update(Buffer.from(x, "base64url")).digest("hex").slice(0, 24)}`,
  );
  return { privateKey, publicKey: x, id };
};

export const grantFor = (
  key: { readonly privateKey: KeyObject },
  thread: string,
  fields: Partial<TurnGrant> = {},
): SignedTurnGrant => {
  const issuedAt = fields.issuedAt ?? Date.now();
  const grant: TurnGrant = {
    v: 1,
    origin: ORIGIN,
    workspace: WORKSPACE,
    thread,
    nonce: randomBytes(16).toString("base64url"),
    issuedAt,
    expiresAt: issuedAt + DEVICE_GRANT_TTL_MS,
    ...fields,
  };
  return {
    grant,
    signature: sign(null, turnGrantBytes(grant), key.privateKey).toString("base64url"),
  };
};

export interface Asked {
  readonly call: string;
  readonly payload: Record<string, unknown>;
}

export const RAN: ReadonlyArray<DeviceExecEvent> = [
  { kind: "asked" },
  { kind: "started" },
  { kind: "output", stream: "stdout", text: "ok\n" },
  { kind: "exit", code: 0, truncated: false, timedOut: false },
];

/** A device that answers as told, and remembers what it was asked. */
export const fakeDevice = (
  key: ReturnType<typeof deviceKey>,
  owner: typeof ADA,
  answers: {
    readonly exec?: Stream.Stream<DeviceExecEvent>;
    readonly read?: unknown;
    readonly app?: unknown;
    /** When the device says it asks, for one whose hello says `asks`; at once when left out. */
    readonly asking?: Effect.Effect<boolean>;
  } = {},
  capabilities: DeviceHello["capabilities"] = ["read", "exec"],
  lent: Pick<
    DeviceHello,
    "anyThread" | "apps" | "appTasks" | "asks" | "name" | "standing" | "waits"
  > = { apps: [NUMBERS] },
) => {
  const asked: Array<Asked> = [];
  const client = {
    "device.exec": (payload: Record<string, unknown>) => {
      asked.push({ call: "exec", payload });
      return answers.exec ?? Stream.fromIterable(RAN);
    },
    "device.asked": () =>
      Effect.map(answers.asking ?? Effect.succeed(true), (asking) => ({ asking })),
    "device.files.read": (payload: Record<string, unknown>) => {
      asked.push({ call: "read", payload });
      if (Effect.isEffect(answers.read)) return answers.read;
      return Effect.succeed(
        answers.read ?? {
          kind: "read",
          data: Buffer.from("hello").toString("base64"),
          truncated: false,
        },
      );
    },
    "device.files.list": (payload: Record<string, unknown>) => {
      asked.push({ call: "list", payload });
      return Effect.succeed({ kind: "listed", entries: [], truncated: false });
    },
    "device.app": (payload: Record<string, unknown>) => {
      asked.push({ call: "app", payload });
      if (Effect.isEffect(answers.app)) return answers.app;
      return Effect.succeed(
        answers.app ?? {
          kind: "seen",
          title: "Budget",
          text: "[1] cell A1",
          image: { mimeType: "image/png", data: "aGk=" },
          until: 0,
        },
      );
    },
    "device.cancel": (payload: Record<string, unknown>) => {
      asked.push({ call: "cancel", payload });
      return Effect.void;
    },
  } as unknown as DeviceClient;
  const device: OnlineDevice = {
    deviceId: key.id,
    owner,
    publicKey: key.publicKey,
    workspace: WORKSPACE,
    hello: {
      protocol: 1,
      deviceId: key.id,
      platform: "darwin",
      capabilities,
      folders: [FOLDER],
      ...lent,
    },
    since: Date.now(),
    client,
  };
  return { device, asked };
};

export const devicesOf = (online: Array<OnlineDevice>) => ({
  list: (workspace: string): ReadonlyArray<DeviceSummary> =>
    online
      .filter((device) => device.workspace === workspace)
      .map((device) => ({
        deviceId: device.deviceId,
        owner: device.owner.id,
        workspace: device.workspace,
        platform: device.hello.platform,
        capabilities: device.hello.capabilities,
        folders: device.hello.folders,
        since: device.since,
      })),
  ownedBy: (owner: string, workspace: string, deviceId: string) =>
    online.find(
      (device) =>
        device.owner.id === owner && device.workspace === workspace && device.deviceId === deviceId,
    ),
  during: <A, E, R>(
    _device: OnlineDevice,
    _kind: "exec" | "read" | "list" | "app",
    request: Effect.Effect<A, E, R>,
  ) => request,
  lasting: <A, E, R>(
    device: OnlineDevice,
    _ms: number,
    run: (on: LastingConnection | undefined) => Effect.Effect<A, E, R>,
  ) => run(online.includes(device) ? { device, leftMs: 15 * 60_000, usedApps: false } : undefined),
  standingOf: (owner: string): ReadonlyArray<OnlineDevice> =>
    online.filter((device) => device.owner.id === owner && device.hello.standing === true),
  anyThreadOf: (owner: string): ReadonlyArray<OnlineDevice> =>
    online.filter((device) => device.owner.id === owner && device.hello.anyThread === true),
});

export const sentCount = (s: FakeSession, count: number) =>
  waitFor(
    "the agent got the message",
    Effect.sync(() => s.sent.length >= count),
  );

export const idle = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    yield* waitFor("idle", runtimes.status(threadId).pipe(Effect.map((s) => s === "idle")));
  });

/**
 * The runtimes with the device tools registered over `online`, and a thread of the workspace with
 * one exchange behind it, idle on a warm session.
 */
export const setup = (
  online: Array<OnlineDevice>,
  thread: { readonly spawnedBy?: { readonly threadId: ThreadId; readonly feature: string } } = {},
  now?: () => number,
  over: Partial<ReturnType<typeof devicesOf>> = {},
) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const store = yield* ThreadStore;
    const fake = yield* FakeAgentControl;
    const devices = { ...devicesOf(online), ...over };
    const turns = makeDeviceTurns({
      devices,
      origin: ORIGIN,
      store,
      recheckEvery: Duration.millis(5),
      ...(now === undefined ? {} : { now }),
    });
    const sunk: Array<SinkRecord> = [];
    const sink = { record: (event: SinkRecord) => Effect.sync(() => void sunk.push(event)) };
    const tools = deviceTools({
      devices,
      turns,
      store,
      sink: sink as never,
      chat: makeDeviceAsksInChat(runtimes),
      scope: yield* Effect.scope,
      recheckEvery: Duration.millis(5),
    });
    yield* (yield* AppToolRegistry).register(tools);
    const created = yield* runtimes
      .create({
        projectRoot: "/work/repo",
        checkout: { kind: "main", path: "/work/repo" },
        workspaceId: WORKSPACE as never,
        kept: { startedBy: ADA.id },
        input: { text: "set up" },
        ...thread,
      })
      .pipe(Effect.provideService(ActingPerson, ADA.id));
    const session = yield* waitFor(
      "the first send",
      fake.latest(created.id).pipe(Effect.map((s) => s.sent.length === 1 && s)),
    );
    yield* session.completeTurn("ready");
    yield* idle(created.id);
    const send = (person: string, grant: SignedTurnGrant | undefined, text = "run the tests") =>
      turns.sending(created.id, person, { text }, grant, runtimes.send(created.id, { text }));
    const as = (person: string) => ({
      send: (grant?: SignedTurnGrant, app?: DeviceNoGrant) =>
        turns
          .sending(
            created.id,
            person,
            { text: "go" },
            grant,
            runtimes.send(created.id, { text: "go" }),
            app,
          )
          .pipe(Effect.provideService(ActingPerson, person)),
      steer: (grant?: SignedTurnGrant, app?: DeviceNoGrant) =>
        turns
          .steering(
            created.id,
            person,
            { text: "and this" },
            grant,
            (messageId) =>
              runtimes.steer(
                created.id,
                { text: "and this" },
                { keep: true, ...(messageId === undefined ? {} : { messageId }) },
              ),
            app,
          )
          .pipe(Effect.provideService(ActingPerson, person)),
    });
    return { runtimes, store, fake, turns, tools, sunk, thread: created, session, send, as };
  });

export const list = (w: { readonly session: FakeSession }) =>
  w.session.callTool(DEVICE_LIST_FILES, {}) as Effect.Effect<Record<string, unknown>>;

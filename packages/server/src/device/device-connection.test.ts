// What a connection's end does to a command under way on it, over the real RPC client, and how a
// command that needs longer than its connection had left gets one that holds it.
import { describe, expect, it } from "@effect/vitest";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import { DEVICE_PROTOCOL_VERSION, type DeviceExecEvent, ThreadId } from "@gram/contracts";
import { DeviceRpcs } from "@gram/contracts/host";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as NetAddress from "effect/net/NetAddress";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as RpcServer from "effect/rpc/RpcServer";
import * as SocketServer from "effect/socket/SocketServer";
import * as Stream from "effect/Stream";
import { streamPair } from "../host/test-stream.ts";
import { waitReal } from "../orchestration/test-harness.ts";
import { RuntimeTestLayer } from "../runtime/test-harness.ts";
import {
  ADA,
  deviceKey,
  FOLDER,
  fakeDevice,
  grantFor,
  sentCount,
  setup,
  WORKSPACE,
} from "./device-tools.testing.ts";
import {
  DEVICE_CONNECTION_MOST_MS,
  type DevicesOptions,
  type LastingConnection,
  makeDevices,
} from "./devices.ts";
import { DEVICE_READ_FILE, DEVICE_RUN } from "./tools.ts";

const MINUTE = 60_000;
const chosen = (on: LastingConnection | undefined) => Effect.succeed(on);
const STARTED: DeviceExecEvent = { kind: "started" };

const clock = () => {
  let time = 1_800_000_000_000;
  return { now: () => time, pass: (ms: number) => void (time += ms) };
};

/** A device that keeps every command running, and dials in when told to. */
const lent = (options: DevicesOptions = {}) => {
  const key = deviceKey();
  const devices = makeDevices(options);
  const commands: Array<string> = [];
  const dial = Effect.gen(function* () {
    const { host, control } = yield* streamPair;
    const socket = yield* NodeSocket.fromDuplex(Effect.succeed(host));
    yield* Layer.launch(
      RpcServer.layer(DeviceRpcs).pipe(
        Layer.provide(
          DeviceRpcs.toLayer(
            DeviceRpcs.of({
              "device.hello": () =>
                Effect.succeed({
                  protocol: DEVICE_PROTOCOL_VERSION,
                  deviceId: key.id,
                  platform: "darwin" as const,
                  capabilities: ["read" as const, "exec" as const],
                  folders: [FOLDER],
                }),
              "device.exec": ({ command }) => {
                commands.push(command);
                return Stream.concat(Stream.make(STARTED), Stream.never);
              },
              "device.files.list": () => Effect.die("not in this test"),
              "device.files.read": () => Effect.die("not in this test"),
              "device.app": () => Effect.die("not in this test"),
              "device.asked": () => Effect.succeed({ asking: false }),
              "device.cancel": () => Effect.void,
              "device.token": () => Effect.die("not in this test"),
            }),
          ),
        ),
        Layer.provide(RpcServer.layerProtocolSocketServer),
        Layer.provide(
          Layer.succeed(SocketServer.SocketServer, {
            address: NetAddress.unixPathAddress("fake-device"),
            run: (handler) => handler(socket).pipe(Effect.ignore, Effect.andThen(Effect.never)),
          }),
        ),
        Layer.provide(RpcSerialization.layerNdjson),
      ),
    ).pipe(Effect.forkScoped);
    const before = now();
    const attached = yield* devices
      .attach(
        {
          deviceId: key.id,
          caller: {
            actor: ADA,
            publicKey: key.publicKey,
            workspace: WORKSPACE,
            path: "/device/connect",
          },
        },
        yield* NodeSocket.fromDuplex(Effect.succeed(control)),
      )
      .pipe(Effect.forkScoped);
    const device = yield* waitReal(
      "the device is online",
      Effect.sync(() => {
        const online = now();
        return online !== undefined && online !== before && online;
      }),
    );
    return { device, attached, drop: Effect.sync(() => host.destroy()) };
  });
  const now = () => devices.ownedBy(ADA.id, WORKSPACE, key.id);
  return { key, devices, commands, dial, now };
};

describe("a command whose device's connection ends", () => {
  it.live("is told apart from one that never ran, and the turn goes on", () =>
    Effect.gen(function* () {
      const { key, devices, commands, dial } = lent();
      const { device, drop } = yield* dial;
      const w = yield* setup([device], {}, undefined, devices);
      yield* w.send(ADA.id, grantFor(key, w.thread.id));
      yield* sentCount(w.session, 2);
      const call = yield* Effect.forkScoped(
        w.session.callTool(DEVICE_RUN, { command: "make release", reason: "publish it" }),
      );
      yield* waitReal(
        "the command runs",
        Effect.sync(() => commands.length === 1),
      );
      yield* drop;
      expect(yield* Fiber.join(call)).toMatchObject({ refused: "cut-off", stdout: "" });
      expect(w.sunk.at(-1)).toMatchObject({ type: "device.finished", data: { ended: "cut-off" } });
      expect(
        yield* w.session.callTool(DEVICE_RUN, { command: "ls", reason: "look" }),
      ).toMatchObject({ refused: "away" });
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );
});

describe("a connection for a long request", () => {
  it.live("is made anew while nothing uses it, when the old one ends too soon", () =>
    Effect.gen(function* () {
      const { now, pass } = clock();
      const { devices, dial } = lent({ now });
      const { device, attached } = yield* dial;
      expect(yield* devices.lasting(device, 14 * MINUTE, chosen)).toEqual({
        device,
        leftMs: DEVICE_CONNECTION_MOST_MS,
        usedApps: false,
      });
      pass(6 * MINUTE);
      expect(yield* devices.lasting(device, 9 * MINUTE, chosen)).toMatchObject({ device });
      const lasting = yield* Effect.forkScoped(devices.lasting(device, 10 * MINUTE, chosen));
      yield* Fiber.join(attached);
      const next = yield* dial;
      const got = yield* Fiber.join(lasting);
      expect(got?.device).toBe(next.device);
      expect(got?.leftMs).toBe(DEVICE_CONNECTION_MOST_MS);
    }).pipe(Effect.scoped),
  );

  it.live("stays as it is while a request runs on it, or once an app was used on it", () =>
    Effect.gen(function* () {
      const { now, pass } = clock();
      const { devices, dial } = lent({ now });
      const { device } = yield* dial;
      pass(10 * MINUTE);
      const same = { device, leftMs: 5 * MINUTE, usedApps: false };
      expect(
        yield* devices.during(device, "read", devices.lasting(device, 10 * MINUTE, chosen)),
      ).toEqual(same);
      yield* devices.during(device, "app", Effect.void);
      expect(yield* devices.lasting(device, 10 * MINUTE, chosen)).toEqual({
        ...same,
        usedApps: true,
      });
    }).pipe(Effect.scoped),
  );

  it.live("counts as in use from when it is chosen, before anything is sent on it", () =>
    Effect.gen(function* () {
      const { now, pass } = clock();
      const { devices, dial } = lent({ now, backWithinMs: 100 });
      const { device } = yield* dial;
      pass(6 * MINUTE);
      const other = yield* devices.lasting(device, 7 * MINUTE, () =>
        devices.lasting(device, 14 * MINUTE, chosen),
      );
      expect(other).toMatchObject({ device, leftMs: 9 * MINUTE });
      expect(yield* devices.lasting(device, 14 * MINUTE, chosen)).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.live("is given up when the device doesn't come back in time", () =>
    Effect.gen(function* () {
      const { now, pass } = clock();
      const { devices, dial } = lent({ now, backWithinMs: 100 });
      const { device } = yield* dial;
      pass(10 * MINUTE);
      expect(yield* devices.lasting(device, 10 * MINUTE, chosen)).toBeUndefined();
    }).pipe(Effect.scoped),
  );
});

describe("a request on a connection that was made anew before it was sent", () => {
  it.effect("says that nothing was done, and goes through when asked again", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const old = fakeDevice(key, ADA);
      const fresh = fakeDevice(key, ADA);
      let looks = 0;
      const w = yield* setup([old.device], {}, undefined, {
        ownedBy: () => ((looks += 1) > before ? fresh.device : old.device),
      });
      let before = Infinity;
      yield* w.send(ADA.id, grantFor(key, w.thread.id));
      yield* sentCount(w.session, 2);
      const read = () =>
        w.session.callTool(DEVICE_READ_FILE, { path: "a.txt" }) as Effect.Effect<object>;
      looks = 0;
      expect(yield* read()).toMatchObject({ text: "hello" });
      before = looks - 1;
      looks = 0;
      expect(yield* read()).toMatchObject({ refused: "renewed" });
      expect(old.asked).toHaveLength(1);
      expect(fresh.asked).toEqual([]);
      expect(yield* read()).toMatchObject({ text: "hello" });
      expect(fresh.asked).toHaveLength(1);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});

describe("device_run on a connection that is about to end", () => {
  it.effect("runs on the new connection, for all the time it asked", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const old = fakeDevice(key, ADA);
      const fresh = fakeDevice(key, ADA);
      const online = [old.device];
      const needed: Array<number> = [];
      const w = yield* setup(online, {}, undefined, {
        lasting: (_device, ms, run) => {
          needed.push(ms);
          online[0] = fresh.device;
          return run({ device: fresh.device, leftMs: 15 * MINUTE, usedApps: false });
        },
        ownedBy: () => online[0],
      });
      yield* w.send(ADA.id, grantFor(key, w.thread.id));
      yield* sentCount(w.session, 2);
      expect(
        yield* w.session.callTool(DEVICE_RUN, {
          command: "make",
          reason: "build",
          timeoutSeconds: 500,
        }),
      ).toMatchObject({ exitCode: 0 });
      expect(needed).toEqual([500_000 + 5 * MINUTE]);
      expect(old.asked).toEqual([]);
      expect(fresh.asked[0]?.payload).toMatchObject({ command: "make", timeoutMs: 500_000 });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("does so for a worker too, whose person sent it nothing", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const fromAny = { apps: [], standing: true, anyThread: true } as const;
      const old = fakeDevice(key, ADA, {}, ["exec"], fromAny);
      const fresh = fakeDevice(key, ADA, {}, ["exec"], fromAny);
      const online = [old.device];
      const w = yield* setup(
        online,
        { spawnedBy: { threadId: ThreadId.make("t-orchestrator"), feature: "site" } },
        undefined,
        {
          lasting: (_device, _ms, run) => {
            online[0] = fresh.device;
            return run({ device: fresh.device, leftMs: 15 * MINUTE, usedApps: false });
          },
        },
      );
      yield* w.runtimes.sendNotice(w.thread.id, "wake:1", { text: "It is time.", wordsFrom: [] });
      yield* sentCount(w.session, 2);
      expect(
        yield* w.session.callTool(DEVICE_RUN, { command: "make", reason: "build" }),
      ).toMatchObject({ exitCode: 0 });
      expect([old.asked.length, fresh.asked.length]).toEqual([0, 1]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("says beforehand how long it can hold one, and runs nothing longer", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const { device, asked } = fakeDevice(key, ADA);
      let usedApps = false;
      const w = yield* setup([device], {}, undefined, {
        lasting: (_device, _ms, run) => run({ device, leftMs: 185_000, usedApps }),
      });
      yield* w.send(ADA.id, grantFor(key, w.thread.id));
      yield* sentCount(w.session, 2);
      const run = (timeoutSeconds: number) =>
        w.session.callTool(DEVICE_RUN, { command: "make", reason: "build", timeoutSeconds });
      expect(yield* run(181)).toMatchObject({
        refused: "too-long-now",
        message: expect.stringMatching(/for 180 seconds: .* once that is done, ask again/),
      });
      usedApps = true;
      expect(yield* run(181)).toMatchObject({
        refused: "too-long-now",
        message: expect.stringMatching(/ends by itself, .* in 185 seconds/),
      });
      expect(asked).toEqual([]);
      expect(yield* run(180)).toMatchObject({ exitCode: 0 });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});

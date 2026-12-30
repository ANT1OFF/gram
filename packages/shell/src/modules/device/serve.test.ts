import type { DeviceExecEvent, DeviceHello } from "@gram/contracts";
import { DeviceRpcs } from "@gram/contracts/host";
import { describe, expect, it, vi } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";
import * as TestClock from "effect/testing/TestClock";
import type { DeviceGate, ExecPayload } from "./gate.ts";
import { DEVICE_SILENT_MS, type DeviceConnection, serveDevice } from "./serve.ts";

/** Two sockets joined back to back, as a dial would join the device and the control plane. */
const socketPair = Effect.gen(function* () {
  const ends: Array<TransformStreamDefaultController<Uint8Array>> = [];
  let dead = false;
  const pipe = (passed: () => void = () => undefined) =>
    new TransformStream<Uint8Array, Uint8Array>({
      start: (controller) => {
        ends.push(controller);
      },
      transform: (chunk, controller) => {
        if (dead) return;
        controller.enqueue(chunk);
        passed();
      },
    });
  let answers = 0;
  const there = pipe();
  const back = pipe(() => {
    answers += 1;
  });
  const device = yield* Socket.fromTransformStream(
    Effect.succeed({ readable: there.readable, writable: back.writable }),
  );
  const server = yield* Socket.fromTransformStream(
    Effect.succeed({ readable: back.readable, writable: there.writable }),
  );
  // Both directions end, as a closed connection's do.
  const close = () => {
    for (const end of ends) end.terminate();
  };
  /** Nothing passes any more, and neither end is told. */
  const goDead = () => {
    dead = true;
  };
  return { device, server, close, goDead, answers: () => answers };
});

const hello: DeviceHello = {
  protocol: 1,
  deviceId: "d-0123456789abcdef01234567" as DeviceHello["deviceId"],
  platform: "linux",
  capabilities: ["read", "exec"],
  folders: [{ id: "f-0123456789abcdef", label: "app" }],
};

/** A gate that records what reached it and answers as told. */
const fakeGate = () => {
  const cancelled: Array<string> = [];
  const stopped: Array<string> = [];
  /** Requests whose caller stopped listening. */
  const left: Array<string> = [];
  const listing: Array<string> = [];
  /** What happened, in order: callers leaving and everything being stopped. */
  const order: Array<string> = [];
  const leaves = (requestId: string, signal: AbortSignal | undefined) =>
    signal?.addEventListener(
      "abort",
      () => {
        left.push(requestId);
        order.push(`left ${requestId}`);
      },
      { once: true },
    );
  let hold: Promise<void> | undefined;
  let holdList: Promise<void> | undefined;
  const gate: DeviceGate = {
    exec: async (payload, emit, signal) => {
      leaves(payload.requestId, signal);
      emit({ kind: "asked" });
      if (hold !== undefined) await hold;
      emit({ kind: "started" });
      emit({ kind: "output", stream: "stdout", text: `ran ${payload.command}\n` });
      emit({ kind: "exit", code: 0, truncated: false, timedOut: false });
    },
    list: async (payload, signal) => {
      listing.push(payload.requestId);
      leaves(payload.requestId, signal);
      if (holdList !== undefined) await holdList;
      return { kind: "listed", entries: [{ name: "a", kind: "file" }], truncated: false };
    },
    read: async (payload, signal) => {
      listing.push(payload.requestId);
      leaves(payload.requestId, signal);
      if (holdList !== undefined) await holdList;
      return { kind: "refused", why: "credential-path" };
    },
    usingAnApp: () => false,
    app: async (payload, signal) => {
      leaves(payload.requestId, signal);
      return { kind: "refused", why: "app-not-lent" };
    },
    asked: async () => false,
    cancel: (id) => {
      cancelled.push(id);
    },
    idle: async () => undefined,
    stepAway: () => undefined,
    stopAll: (why) => {
      stopped.push(why);
      order.push(`stopped ${why}`);
    },
  };
  return {
    gate,
    cancelled,
    stopped,
    left,
    listing,
    order,
    holdUntil: (promise: Promise<void>) => {
      hold = promise;
    },
    holdListUntil: (promise: Promise<void>) => {
      holdList = promise;
    },
  };
};

const request = (requestId: string): ExecPayload => ({
  requestId,
  grant: {
    grant: {
      v: 1,
      origin: "https://gram.example.com",
      workspace: "w1",
      thread: "t1",
      nonce: "bm9uY2Vub25jZW5vbmNl",
      issuedAt: 0,
      expiresAt: 600_000,
    },
    signature: "A".repeat(86),
  },
  thread: { id: "t1", title: "Fix the build" },
  actor: { id: "ada", name: "Ada" },
  folderId: "f-0123456789abcdef",
  command: "npm test",
});

const connected = (
  connection: DeviceConnection,
  options?: Parameters<typeof serveDevice>[2],
  over?: Effect.Success<typeof socketPair>,
) =>
  Effect.gen(function* () {
    const pair = over ?? (yield* socketPair);
    const serving = yield* serveDevice(pair.device, connection, options).pipe(Effect.forkScoped);
    const protocol = yield* RpcClient.makeProtocolSocket({ retryPolicy: Schedule.recurs(0) }).pipe(
      Effect.provideService(Socket.Socket, pair.server),
      Effect.provide(RpcSerialization.layerNdjson),
    );
    const client = yield* RpcClient.make(DeviceRpcs).pipe(
      Effect.provideService(RpcClient.Protocol, protocol),
    );
    return { client, serving, close: pair.close, goDead: pair.goDead, answers: pair.answers };
  });

/** A connection that has said hello, on the test's clock, with a sleep the timers don't see. */
const connectedOnTestClock = (fake: ReturnType<typeof fakeGate>) =>
  Effect.gen(function* () {
    const clock = yield* Clock.Clock;
    let slept = 0;
    const made = yield* connected(
      { hello: () => hello, gate: fake.gate, token: async () => "fresh" },
      { elapsed: () => clock.currentTimeMillisUnsafe() + slept },
    );
    yield* made.client["device.hello"]();
    return {
      ...made,
      sleepFor: (ms: number) => {
        slept += ms;
      },
    };
  });

/** Waits, on the real clock, for something the other side of the socket does. */
const until = (done: () => boolean) =>
  Effect.promise(() => vi.waitUntil(done, { timeout: 1_000, interval: 5 }));

describe("serving a device", () => {
  it.effect("says hello, and runs, lists and reads through the gate", () =>
    Effect.gen(function* () {
      const fake = fakeGate();
      const { client } = yield* connected({
        hello: () => hello,
        gate: fake.gate,
        token: async () => "fresh",
      });
      expect(yield* client["device.hello"]()).toEqual(hello);
      const events = yield* client["device.exec"](request("r1")).pipe(Stream.runCollect);
      expect([...events].map((event: DeviceExecEvent) => event.kind)).toEqual([
        "asked",
        "started",
        "output",
        "exit",
      ]);
      const listed = yield* client["device.files.list"]({ ...request("r2"), path: "", limit: 5 });
      expect(listed).toMatchObject({ kind: "listed" });
      const read = yield* client["device.files.read"]({
        ...request("r3"),
        path: ".env",
        maxBytes: 5,
      });
      expect(read).toEqual({ kind: "refused", why: "credential-path" });
      yield* client["device.cancel"]({ requestId: "r9" });
      expect(fake.cancelled).toEqual(["r9"]);
      const token = yield* client["device.token"]();
      expect(Redacted.value(token.accessToken)).toBe("fresh");
    }).pipe(Effect.scoped),
  );

  it.effect("takes a command back when the control plane stops listening to it", () =>
    Effect.gen(function* () {
      const fake = fakeGate();
      const held = Promise.withResolvers<void>();
      fake.holdUntil(held.promise);
      const { client } = yield* connected({
        hello: () => hello,
        gate: fake.gate,
        token: async () => "fresh",
      });
      const listening = yield* client["device.exec"](request("r1")).pipe(
        Stream.take(1),
        Stream.runCollect,
      );
      expect([...listening]).toEqual([{ kind: "asked" }]);
      // Taking one event and stopping is the control plane cancelling the call.
      expect(fake.left).toEqual(["r1"]);
      held.resolve();
    }).pipe(Effect.scoped),
  );

  it.effect("takes a listing back when the control plane stops waiting for it", () =>
    Effect.gen(function* () {
      const fake = fakeGate();
      const held = Promise.withResolvers<void>();
      fake.holdListUntil(held.promise);
      const { client } = yield* connected({
        hello: () => hello,
        gate: fake.gate,
        token: async () => "fresh",
      });
      const listing = yield* client["device.files.list"]({
        ...request("r2"),
        path: ".",
        limit: 10,
      }).pipe(Effect.forkScoped);
      yield* until(() => fake.listing.length > 0);
      yield* Fiber.interrupt(listing);
      yield* until(() => fake.left.length > 0);
      expect(fake.left).toEqual(["r2"]);
      const reading = yield* client["device.files.read"]({
        ...request("r3"),
        path: "README.md",
        maxBytes: 10,
      }).pipe(Effect.forkScoped);
      yield* until(() => fake.listing.length > 1);
      yield* Fiber.interrupt(reading);
      yield* until(() => fake.left.length > 1);
      expect(fake.left).toEqual(["r2", "r3"]);
      held.resolve();
    }).pipe(Effect.scoped),
  );

  it.effect("asks for one token at a time, and ends the connection when none comes in time", () =>
    Effect.gen(function* () {
      const fake = fakeGate();
      let asked = 0;
      const { client, serving } = yield* connected(
        {
          hello: () => hello,
          gate: fake.gate,
          token: () => {
            asked += 1;
            return new Promise<string | undefined>(() => undefined);
          },
        },
        { tokenWaitMs: 50 },
      );
      for (let i = 0; i < 20; i += 1) yield* client["device.token"]().pipe(Effect.forkScoped);
      const end = yield* Fiber.join(serving);
      expect(end).toBe("no-token");
      expect(asked).toBe(1);
      expect(fake.stopped).toEqual(["away"]);
    }).pipe(Effect.scoped),
  );

  it.effect("closes the connection itself when it can't renew its token", () =>
    Effect.gen(function* () {
      const fake = fakeGate();
      const { client, serving } = yield* connected({
        hello: () => hello,
        gate: fake.gate,
        token: async () => undefined,
      });
      yield* client["device.token"]().pipe(Effect.forkScoped);
      expect(yield* Fiber.join(serving)).toBe("no-token");
      expect(fake.stopped).toEqual(["away"]);
    }).pipe(Effect.scoped),
  );

  it.effect("ends, stopping everything under way, when the other side closes", () =>
    Effect.gen(function* () {
      const fake = fakeGate();
      const { client, serving, close } = yield* connected({
        hello: () => hello,
        gate: fake.gate,
        token: async () => "fresh",
      });
      yield* client["device.hello"]();
      close();
      expect(yield* Fiber.join(serving)).toBe("closed");
      expect(fake.stopped).toEqual(["away"]);
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    { how: "closes", reason: new Socket.SocketCloseError({ code: 1012 }) },
    { how: "is lost", reason: new Socket.SocketReadError({ cause: new Error("reset") }) },
  ])("stops what waits on the person before the calls end when the connection $how", ({ reason }) =>
    Effect.gen(function* () {
      const fake = fakeGate();
      const held = Promise.withResolvers<void>();
      fake.holdUntil(held.promise);
      fake.holdListUntil(held.promise);
      const pair = yield* socketPair;
      const lost = Promise.withResolvers<void>();
      const breaks = Effect.andThen(
        Effect.promise(() => lost.promise),
        Effect.fail(new Socket.SocketError({ reason })),
      );
      const device = Socket.make({
        reader: Effect.map(pair.device.reader, (reader) => ({
          ...reader,
          pull: Effect.raceFirst(reader.pull, breaks),
        })),
        writer: pair.device.writer,
      });
      const { client, serving } = yield* connected(
        { hello: () => hello, gate: fake.gate, token: async () => "fresh" },
        undefined,
        { ...pair, device },
      );
      yield* client["device.exec"](request("r1")).pipe(Stream.runDrain, Effect.forkScoped);
      yield* client["device.files.list"]({ ...request("r2"), path: ".", limit: 10 }).pipe(
        Effect.forkScoped,
      );
      yield* until(() => fake.listing.length > 0);
      lost.resolve();
      expect(yield* Fiber.join(serving)).toBe("closed");
      expect(fake.order[0]).toBe("stopped away");
      expect(fake.stopped).toEqual(["away"]);
      expect(fake.left.toSorted()).toEqual(["r1", "r2"]);
      held.resolve();
    }).pipe(Effect.scoped),
  );

  it.effect("ends when what serves the connection fails before reading from it", () =>
    Effect.gen(function* () {
      const fake = fakeGate();
      const { device } = yield* socketPair;
      const broken = Socket.make({ reader: device.reader, writer: Effect.die(new Error("gone")) });
      const end = yield* serveDevice(broken, {
        hello: () => hello,
        gate: fake.gate,
        token: async () => "fresh",
      });
      expect(end).toBe("closed");
      expect(fake.stopped).toEqual(["away"]);
    }).pipe(Effect.scoped),
  );

  it.effect("stops everything under way when the device ends the connection", () =>
    Effect.gen(function* () {
      const fake = fakeGate();
      const { client, serving } = yield* connected({
        hello: () => hello,
        gate: fake.gate,
        token: async () => "fresh",
      });
      yield* client["device.hello"]();
      yield* Fiber.interrupt(serving);
      expect(fake.stopped).toEqual(["away"]);
    }).pipe(Effect.scoped),
  );

  it.effect("stops what waits on the person before the calls end, when the device ends it", () =>
    Effect.gen(function* () {
      const fake = fakeGate();
      const held = Promise.withResolvers<void>();
      fake.holdListUntil(held.promise);
      const { client, serving } = yield* connected({
        hello: () => hello,
        gate: fake.gate,
        token: async () => "fresh",
      });
      yield* client["device.files.list"]({ ...request("r1"), path: ".", limit: 10 }).pipe(
        Effect.forkScoped,
      );
      yield* until(() => fake.listing.length > 0);
      // A lock, a quit or lending stopping: the device interrupts serving.
      yield* Fiber.interrupt(serving);
      expect(fake.order[0]).toBe("stopped away");
      held.resolve();
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a connection that is only pinged, and ends it once it falls silent", () =>
    Effect.gen(function* () {
      const fake = fakeGate();
      const { serving, answers, goDead } = yield* connectedOnTestClock(fake);
      for (let pings = 0; pings < 60; pings += 1) {
        const before = answers();
        yield* TestClock.adjust("5 seconds");
        yield* until(() => answers() > before);
      }
      expect(serving.pollUnsafe()).toBeUndefined();
      goDead();
      yield* TestClock.adjust(DEVICE_SILENT_MS - 1_000);
      expect(serving.pollUnsafe()).toBeUndefined();
      expect(fake.stopped).toEqual([]);
      yield* TestClock.adjust("1 second");
      expect(yield* Fiber.join(serving)).toBe("closed");
      expect(fake.stopped).toEqual(["away"]);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a connection to a control plane so slow that it had given the device up", () =>
    Effect.gen(function* () {
      const fake = fakeGate();
      const clock = yield* Clock.Clock;
      const pair = yield* socketPair;
      const serving = yield* serveDevice(
        pair.device,
        { hello: () => hello, gate: fake.gate, token: async () => "fresh" },
        { elapsed: () => clock.currentTimeMillisUnsafe() },
      ).pipe(Effect.forkScoped);
      // A write waits for its own end's reader, and the device's answers wait to be read.
      const { pull } = yield* pair.server.reader;
      yield* pull.pipe(Effect.forever, Effect.ignore, Effect.forkScoped);
      const writer = yield* pair.server.writer;
      for (let pings = 1; pings <= 3; pings += 1) {
        yield* writer.write('{"_tag":"Ping"}\n');
        yield* until(() => pair.answers() === pings);
        // Twice the 20 s after which the control plane gives a device up.
        yield* TestClock.adjust("40 seconds");
      }
      expect(serving.pollUnsafe()).toBeUndefined();
      expect(fake.stopped).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("stops a command and an ask as away when the connection falls silent", () =>
    Effect.gen(function* () {
      const fake = fakeGate();
      const held = Promise.withResolvers<void>();
      fake.holdUntil(held.promise);
      fake.holdListUntil(held.promise);
      const { client, serving, goDead } = yield* connectedOnTestClock(fake);
      const seen: Array<DeviceExecEvent> = [];
      yield* client["device.exec"](request("r1")).pipe(
        Stream.runForEach((event) => Effect.sync(() => seen.push(event))),
        Effect.forkScoped,
      );
      yield* client["device.files.list"]({ ...request("r2"), path: ".", limit: 10 }).pipe(
        Effect.forkScoped,
      );
      yield* until(() => seen.length > 0 && fake.listing.length > 0);
      goDead();
      yield* TestClock.adjust(DEVICE_SILENT_MS);
      expect(yield* Fiber.join(serving)).toBe("closed");
      expect(fake.order[0]).toBe("stopped away");
      expect(fake.stopped).toEqual(["away"]);
      expect(fake.left.toSorted()).toEqual(["r1", "r2"]);
      held.resolve();
    }).pipe(Effect.scoped),
  );

  it.effect("ends at once on waking from a sleep its timers stood still in", () =>
    Effect.gen(function* () {
      const fake = fakeGate();
      const { serving, goDead, sleepFor } = yield* connectedOnTestClock(fake);
      goDead();
      sleepFor(3_600_000);
      yield* TestClock.adjust("1 second");
      expect(yield* Fiber.join(serving)).toBe("closed");
      expect(fake.stopped).toEqual(["away"]);
    }).pipe(Effect.scoped),
  );
});

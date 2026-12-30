import type { DeviceExecEvent, DeviceHello } from "@gram/contracts";
import { DeviceRpcs } from "@gram/contracts/host";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as NetAddress from "effect/net/NetAddress";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as RpcServer from "effect/rpc/RpcServer";
import * as Socket from "effect/socket/Socket";
import * as SocketServer from "effect/socket/SocketServer";
import type { DeviceGate } from "./gate.ts";

/**
 * Serves `DeviceRpcs` on one connection the device dialled: the control plane is the client, and
 * everything it asks goes through the gate. The connection is the device's to end: on a lock, a
 * quit, lending stopping, or a sign-in it can't renew, the caller interrupts this, and every ask
 * and command under way is stopped with it.
 */

export interface DeviceConnection {
  readonly hello: () => DeviceHello;
  readonly gate: DeviceGate;
  /**
   * A fresh access token for this connection, minted from the device's own sign-in. Undefined
   * when it can't be had: the device then closes the connection itself.
   */
  readonly token: () => Promise<string | undefined>;
}

/** Why a served connection ended. */
export type DeviceServeEnd = "closed" | "no-token";

/** How long a fresh token may take before the connection ends without one. */
export const DEVICE_TOKEN_WAIT_MS = 30_000;

/**
 * How long nothing at all may come from the control plane before the device takes the connection
 * for dead. The control plane pings every 5 s and gives a device up after 20 s of silence, but a
 * network that goes without a word tells the device nothing. Longer than the control plane's own
 * limit, so one that is only slow keeps its device. Measured every second, by a clock that goes on
 * while the machine sleeps: a timer can stand still then.
 */
export const DEVICE_SILENT_MS = 45_000;
const SILENCE_CHECK_MS = 1_000;

const sharedToken = (token: () => Promise<string | undefined>, waitMs: number) => {
  let pending: Promise<string | undefined> | undefined;
  return (): Promise<string | undefined> => {
    if (pending !== undefined) return pending;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<undefined>((done) => {
      timer = setTimeout(() => done(undefined), waitMs);
    });
    const next = Promise.race([
      Promise.resolve()
        .then(token)
        .catch(() => undefined),
      late,
    ]).finally(() => {
      clearTimeout(timer);
      pending = undefined;
    });
    pending = next;
    return next;
  };
};

const handlersFor = (
  connection: DeviceConnection,
  end: Deferred.Deferred<DeviceServeEnd>,
  tokenWaitMs: number,
) => {
  const freshToken = sharedToken(connection.token, tokenWaitMs);
  return DeviceRpcs.toLayer(
    DeviceRpcs.of({
      "device.hello": () => Effect.sync(() => connection.hello()),
      "device.exec": (payload) =>
        Stream.callback<DeviceExecEvent>((queue) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              let over = false;
              const left = new AbortController();
              void connection.gate
                .exec(
                  payload,
                  (event) => {
                    if (!over) Queue.offerUnsafe(queue, event);
                  },
                  left.signal,
                )
                .catch(() => undefined)
                .finally(() => {
                  over = true;
                  Queue.endUnsafe(queue);
                });
              return left;
            }),
            (left) => Effect.sync(() => left.abort()),
          ),
        ),
      "device.files.list": (payload) =>
        Effect.promise((left) => connection.gate.list(payload, left)),
      "device.files.read": (payload) =>
        Effect.promise((left) => connection.gate.read(payload, left)),
      "device.app": (payload) => Effect.promise((left) => connection.gate.app(payload, left)),
      "device.asked": ({ requestId }) =>
        Effect.promise((left) => connection.gate.asked(requestId, left)).pipe(
          Effect.map((asking) => ({ asking })),
        ),
      "device.cancel": ({ requestId }) => Effect.sync(() => connection.gate.cancel(requestId)),
      "device.token": () =>
        Effect.promise(freshToken).pipe(
          Effect.flatMap((token) =>
            token === undefined
              ? Deferred.succeed(end, "no-token").pipe(Effect.andThen(Effect.never))
              : Effect.succeed({ accessToken: Redacted.make(token) }),
          ),
        ),
    }),
  );
};

const socketEndingOnSilence = (
  socket: Socket.Socket,
  elapsed: () => number,
  silent: Effect.Effect<unknown>,
  opened: Effect.Effect<void>,
): Socket.Socket => {
  const silence = Effect.gen(function* () {
    const from = elapsed();
    while (elapsed() - from < DEVICE_SILENT_MS) yield* Effect.sleep(SILENCE_CHECK_MS);
    yield* silent;
    return yield* Effect.never;
  });
  return Socket.make({
    reader: socket.reader.pipe(
      Effect.tap(() => opened),
      Effect.map((reader) => ({ ...reader, pull: Effect.raceFirst(reader.pull, silence) })),
    ),
    writer: socket.writer,
  });
};

/**
 * Serves until the connection ends, in whatever way, or the device can't renew its token. The RPC
 * server takes only a close for an end: a refused dial, a reset or a cut is a defect to it, which
 * `Effect.ignore` lets through. Interrupted, it stops every ask and command under way.
 */
export const serveDevice = (
  socket: Socket.Socket,
  connection: DeviceConnection,
  options: {
    readonly tokenWaitMs?: number;
    /** A clock that only goes forward, and goes on while the machine sleeps. */
    readonly elapsed?: () => number;
    /** The dial was taken: the connection is open. */
    readonly onOpen?: () => void;
  } = {},
): Effect.Effect<DeviceServeEnd> => {
  const elapsed = options.elapsed ?? (() => performance.now());
  let stopped = false;
  const stopAll = Effect.sync(() => {
    if (stopped) return;
    stopped = true;
    connection.gate.stopAll("away");
  });
  return Effect.gen(function* () {
    const end = yield* Deferred.make<DeviceServeEnd>();
    const oneConnection = Layer.succeed(SocketServer.SocketServer, {
      address: NetAddress.unixPathAddress("device-stream"),
      run: (handler) =>
        handler(
          socketEndingOnSilence(
            socket,
            elapsed,
            Deferred.succeed(end, "closed"),
            Effect.sync(() => options.onOpen?.()),
          ),
        ).pipe(
          Effect.exit,
          Effect.andThen(Deferred.succeed(end, "closed")),
          Effect.andThen(Effect.never),
        ),
    });
    yield* Layer.build(
      RpcServer.layer(DeviceRpcs).pipe(
        Layer.provide(handlersFor(connection, end, options.tokenWaitMs ?? DEVICE_TOKEN_WAIT_MS)),
        Layer.provide(RpcServer.layerProtocolSocketServer),
        Layer.provide(oneConnection),
        Layer.provide(RpcSerialization.layerNdjson),
      ),
    );
    yield* Effect.addFinalizer(() => stopAll);
    return yield* Deferred.await(end);
  }).pipe(Effect.scoped, Effect.ensuring(stopAll));
};

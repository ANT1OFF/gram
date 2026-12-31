import { randomBytes } from "node:crypto";
import {
  type HostId,
  hostOf,
  LOCAL_HOST_ID,
  sessionHostOf,
  type Thread,
  ThreadId,
} from "@gram/contracts";
import { HostFailed, type HostOpenPort, LOOPBACK_CHUNK_BYTES } from "@gram/contracts/host";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { OnDemand } from "../embedding/on-demand.ts";
import { ActingPerson } from "../embedding/person.ts";
import {
  machineHoldsUnreadable,
  NOT_READABLE,
  onPrivatePlaced,
  readableByOf,
  readerMay,
} from "../embedding/readable-by.ts";
import {
  mayReachThread,
  NOT_YOUR_MACHINE,
  type OwnerOf,
  ownersOf,
  RoutedFor,
} from "../host/ownership.ts";
import { makeKeyedLock } from "../git/keyed-lock.ts";
import type { HostLoopbackConnection } from "../host/protocol.ts";
import { type WorkerHost, WorkerHosts, type WorkerHostsShape } from "../host/worker-host.ts";
import { RemoteHosts } from "../host/remote-hosts.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { type HttpServerRequest, HttpServerResponse, Socket } from "../platform/unstable.ts";
import {
  type Actor,
  type FrontedIdentityConfig,
  SOCKET_LIFETIME_MS,
} from "../http/fronted-identity.ts";
import { ActingInWindow } from "../rpc/window-reach.ts";
import { connectionUse, tellUse, toldNowAndThen } from "./port-use.ts";

/** `GET ?thread=<id>`: the ports open on the thread's machine for its work, `{ports: [{port, command}]}`. */
export const THREAD_PORTS_PATH = "/threads/ports";
/**
 * A WebSocket, `?thread=<id>&port=<port>`, that is one connection to a port `THREAD_PORTS_PATH`
 * lists. Binary messages carry its bytes both ways. Text messages are about them: `end` says that
 * a side has no more to send, and `took <n>` how many bytes a side has passed on in all. Neither
 * side sends more than `WINDOW_BYTES` past what the other took.
 */
export const THREAD_PORTS_CONNECT_PATH = "/threads/ports/connect";
export const THREAD_PORTS_PATHS: ReadonlySet<string> = new Set([
  THREAD_PORTS_PATH,
  THREAD_PORTS_CONNECT_PATH,
]);

/** The most bytes either side sends that the other hasn't passed on: a slow one mustn't fill memory. */
export const WINDOW_BYTES = 1024 * 1024;
const LISTING_REUSED_MS = 5_000;
const LISTING_MS = 25_000;
const RECORDED_AS_ONE_MS = 15 * 60_000;
const KEPT_MAX = 512;

export interface ThreadPortsDeps {
  readonly store: Pick<ThreadStore["Service"], "getThread" | "appendActorEvents">;
  readonly hosts: Pick<WorkerHostsShape, "get">;
  readonly ownerOf: () => OwnerOf;
  /** Told of a machine as a person uses one of its ports. It must not wait. */
  readonly inUse?: ((hostId: HostId) => Effect.Effect<void>) | undefined;
}

const SHARED_MACHINE =
  "This thread's machine also holds a thread you can't see, so its ports can't be opened.";

const UNLISTED = "This thread's machine couldn't say which ports are open.";

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

const json = (status: number, body: unknown) => HttpServerResponse.jsonUnsafe(body, { status });
const refusal = (status: number, tag: string, message: string) =>
  json(status, { _tag: tag, message });

const foldersOnSessionHost = (thread: Thread) => {
  const host = sessionHostOf(thread);
  return [
    ...new Set(
      [
        thread.checkout,
        ...(thread.currentCheckout === undefined ? [] : [thread.currentCheckout]),
        ...(thread.extraCheckouts ?? []),
      ]
        .filter((checkout) => hostOf(checkout) === host)
        .map((checkout) => checkout.path),
    ),
  ];
};

const listingKey = (thread: Thread) => `${sessionHostOf(thread)} ${thread.id}`;

const openAmong = (ports: ReadonlyArray<HostOpenPort>, port: number) =>
  ports.find((each) => each.port === port);

const dropOldest = (kept: Map<string, unknown>) => {
  for (const key of kept.keys()) {
    if (kept.size <= KEPT_MAX) return;
    kept.delete(key);
  }
};

/**
 * Carries one connection between `socket` and the machine's port. It ends when the port's side
 * ends, when the caller goes, or when the tunnel fails. What the caller sends is held, up to
 * `WINDOW_BYTES`, while the port doesn't read, so that what it says and its leaving are still heard.
 * What it sends once the port reads no more is dropped: the port's answer may still be on its way.
 * `inUse` runs as the caller sends what a person does (`connectionUse`), and never as the port sends.
 */
export const bridge = (
  socket: Socket.Socket,
  tunnels: HostLoopbackConnection,
  { host, port }: Pick<HostOpenPort, "host" | "port">,
  inUse: Effect.Effect<void> = Effect.void,
) =>
  Effect.gen(function* () {
    const { pull } = yield* socket.reader;
    const { write } = yield* socket.writer;
    const tunnelId = randomBytes(12).toString("base64url");
    const held = yield* Queue.unbounded<Uint8Array | "end">();
    const connected = yield* Deferred.make<void>();
    let sent = 0;
    let took = 0;
    let room = yield* Deferred.make<void>();
    let received = 0;
    let passedOn = 0;
    const personSent = connectionUse();

    const fromPort = tunnels.open(tunnelId, host, port).pipe(
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          if (event.type === "connected") return yield* Deferred.succeed(connected, undefined);
          const bytes = Buffer.from(event.data, "base64");
          for (;;) {
            const nextTook = yield* Deferred.make<void>();
            room = nextTook;
            if (sent + bytes.length - took <= WINDOW_BYTES) break;
            yield* Deferred.await(nextTook);
          }
          sent += bytes.length;
          yield* write(bytes);
        }),
      ),
      Effect.andThen(write("end")),
      Effect.andThen(write(new Socket.CloseEvent(1000, "ended"))),
    );

    const toPort = Effect.gen(function* () {
      yield* Deferred.await(connected);
      let told = 0;
      let portReads = true;
      const whilePortReads = <R>(effect: Effect.Effect<void, unknown, R>) =>
        Effect.suspend(() => (portReads ? effect : Effect.void)).pipe(
          Effect.catch(() => Effect.sync(() => void (portReads = false))),
        );
      for (;;) {
        const next = yield* Queue.take(held);
        if (next === "end") {
          yield* whilePortReads(tunnels.end(tunnelId));
          continue;
        }
        for (let at = 0; at < next.length; at += LOOPBACK_CHUNK_BYTES) {
          const chunk = Buffer.from(next.subarray(at, at + LOOPBACK_CHUNK_BYTES));
          yield* whilePortReads(tunnels.send(tunnelId, chunk.toString("base64")));
          passedOn += chunk.length;
          if (passedOn - told < WINDOW_BYTES / 4) continue;
          told = passedOn;
          yield* write(`took ${passedOn}`);
        }
      }
    });

    const refused = write(new Socket.CloseEvent(1008, "not a message this takes"));
    const fromCaller = Effect.gen(function* () {
      for (;;) {
        for (const frame of yield* pull) {
          if (typeof frame !== "string") {
            received += frame.length;
            if (received - passedOn > WINDOW_BYTES) return yield* refused;
            yield* Queue.offer(held, frame);
            if (personSent(frame)) yield* inUse;
            continue;
          }
          if (frame === "end") {
            yield* Queue.offer(held, frame);
            continue;
          }
          const said = /^took (\d{1,15})$/.exec(frame);
          const count = said === null ? undefined : Number(said[1]);
          if (count === undefined || count < took || count > sent) return yield* refused;
          took = count;
          yield* Deferred.succeed(room, undefined);
        }
      }
    });

    yield* Effect.raceFirst(Effect.raceFirst(fromPort, toPort), fromCaller).pipe(
      Effect.catch(() =>
        write(new Socket.CloseEvent(1011, "the port didn't answer")).pipe(Effect.ignore),
      ),
    );
  }).pipe(Effect.scoped, Effect.ignore);

const untilMachineHoldsUnreadable = (reader: { readonly subject: string }, hostId: HostId) =>
  Effect.callback<void>((resume) => {
    const look = () => {
      if (!machineHoldsUnreadable(reader, hostId)) return;
      stop();
      resume(Effect.void);
    };
    const stop = onPrivatePlaced(look);
    look();
    return Effect.sync(stop);
  });

/**
 * A thread's open ports for the person who may use its terminals: a member who may see the thread
 * and reach its machine. What a terminal there reaches on the machine's loopback is no more than
 * its person could already, so a port that isn't the thread's work is refused to keep a mistake
 * from reaching the machine's own services, not as the boundary between people.
 */
export const threadPortsRoutes = (deps: ThreadPortsDeps) => {
  const listed = new Map<
    string,
    { readonly at: number; readonly ports: ReadonlyArray<HostOpenPort> }
  >();
  const recorded = new Map<string, number>();

  const listings = makeKeyedLock<string>();

  const sweep = (thread: Thread, host: WorkerHost) =>
    Effect.gen(function* () {
      if (host.openPorts === undefined) return [];
      const at = yield* Clock.currentTimeMillis;
      const ports = yield* host.openPorts(foldersOnSessionHost(thread));
      listed.delete(listingKey(thread));
      listed.set(listingKey(thread), { at, ports });
      dropOldest(listed);
      return ports;
    });

  const list = (thread: Thread, host: WorkerHost) =>
    Effect.gen(function* () {
      const asked = yield* Clock.currentTimeMillis;
      return yield* listings.withLock(
        host.id,
        Effect.suspend(() => {
          const known = listed.get(listingKey(thread));
          return known !== undefined && known.at >= asked
            ? Effect.succeed(known.ports)
            : sweep(thread, host);
        }),
      );
    }).pipe(
      Effect.raceFirst(
        Effect.sleep(LISTING_MS).pipe(
          Effect.andThen(Effect.fail(new HostFailed({ message: "No answer in time." }))),
        ),
      ),
    );

  const openAt = (thread: Thread, host: WorkerHost, port: number) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const known = listed.get(listingKey(thread));
      const recent =
        known !== undefined && now - known.at < LISTING_REUSED_MS
          ? openAmong(known.ports, port)
          : undefined;
      return recent ?? openAmong(yield* list(thread, host), port);
    });

  const record = (actor: Actor, thread: Thread, port: number) =>
    Effect.gen(function* () {
      const key = `${actor.id} ${thread.id} ${port}`;
      const at = yield* Clock.currentTimeMillis;
      if (at - (recorded.get(key) ?? -Infinity) < RECORDED_AS_ONE_MS) return;
      recorded.delete(key);
      recorded.set(key, at);
      dropOldest(recorded);
      yield* deps.store.appendActorEvents([
        {
          at,
          actor: { id: actor.id, name: actor.name, role: actor.role },
          action: "thread.ports.connect",
          threadId: thread.id,
          data: { threadId: thread.id, port },
        },
      ]);
    }).pipe(
      Effect.catchCause((cause) => Effect.logError("a port's opening went unrecorded", cause)),
    );

  return (
    request: HttpServerRequest.HttpServerRequest,
    {
      path,
      searchParams: params,
    }: { readonly path: string; readonly searchParams: URLSearchParams },
    actor: Actor,
    identity: Pick<FrontedIdentityConfig, "socketLifetimeMs">,
  ) =>
    Effect.gen(function* () {
      if (request.method !== "GET") return refusal(405, "MethodNotAllowed", "method not allowed");
      if (actor.role !== "member")
        return refusal(403, "Forbidden", "read-only: a viewer can't reach a machine's ports");
      const named = params.getAll("thread");
      const threadId = Option.getOrUndefined(decodeThreadId(named[0]));
      if (
        named.length !== 1 ||
        threadId === undefined ||
        !readerMay({ subject: actor.id }, readableByOf(threadId))
      )
        return refusal(404, "NotFound", NOT_READABLE);
      const thread = yield* deps.store
        .getThread(threadId)
        .pipe(Effect.orElseSucceed(() => undefined));
      if (thread === undefined) return refusal(404, "NotFound", NOT_READABLE);
      if (!(yield* mayReachThread(deps.store.getThread, deps.ownerOf(), threadId)))
        return refusal(403, "Forbidden", NOT_YOUR_MACHINE);
      const hostId = sessionHostOf(thread);
      if (hostId === LOCAL_HOST_ID)
        return refusal(409, "InvalidState", "This thread has no machine of its own.");
      if (machineHoldsUnreadable({ subject: actor.id }, hostId))
        return refusal(409, "InvalidState", SHARED_MACHINE);
      const host = yield* deps.hosts.get(hostId).pipe(Effect.orElseSucceed(() => undefined));
      if (host === undefined)
        return refusal(409, "HostUnavailable", "This thread's machine isn't running.");
      if (host.openPorts === undefined || host.loopback === undefined)
        return refusal(
          409,
          "InvalidState",
          "This thread's machine is too old to open its ports, or runs no commands and so has none.",
        );

      if (path === THREAD_PORTS_PATH)
        return json(200, {
          ports: (yield* list(thread, host)).map(({ port, command }) => ({
            port,
            command,
          })),
        });

      const asked = params.getAll("port");
      const port = /^[1-9]\d{3,4}$/.test(asked[0] ?? "") ? Number(asked[0]) : undefined;
      if (asked.length !== 1 || port === undefined)
        return refusal(400, "BadRequest", "`port` is one port's number");
      if (
        request.headers["upgrade"]?.toLowerCase() !== "websocket" ||
        !/(?:^|,)\s*upgrade\s*(?:,|$)/i.test(request.headers["connection"] ?? "")
      )
        return refusal(400, "BadRequest", "WebSocket required");
      const open = yield* openAt(thread, host, port);
      if (open === undefined)
        return refusal(404, "NotFound", "Nothing of this thread's is open on that port.");
      yield* record(actor, thread, port);
      const socket = yield* request.upgrade.pipe(Effect.orElseSucceed(() => undefined));
      if (socket === undefined) return refusal(400, "BadRequest", "WebSocket required");
      yield* Effect.raceFirst(
        Effect.raceFirst(
          untilMachineHoldsUnreadable({ subject: actor.id }, hostId),
          Effect.sleep(identity.socketLifetimeMs ?? SOCKET_LIFETIME_MS),
        ),
        bridge(socket, host.loopback, open, deps.inUse?.(hostId)),
      );
      return HttpServerResponse.empty();
    }).pipe(
      Effect.catchTag("HostFailed", (error) =>
        Effect.logError("a thread's ports couldn't be listed", error).pipe(
          Effect.as(refusal(502, "HostFailed", UNLISTED)),
        ),
      ),
      Effect.catchTag("HostUnavailable", () =>
        Effect.succeed(refusal(409, "HostUnavailable", "This thread's machine isn't running.")),
      ),
      Effect.provideService(ActingPerson, actor.id),
      Effect.provideService(ActingInWindow, actor.window === true),
      Effect.provideService(RoutedFor, { person: actor.id }),
    );
};

/** The routes over this server's own threads and machines; none where it has no machines. */
export const threadPortsHere = Effect.gen(function* () {
  const store = yield* Effect.serviceOption(ThreadStore);
  const hosts = yield* Effect.serviceOption(WorkerHosts);
  const remote = Option.getOrUndefined(yield* Effect.serviceOption(RemoteHosts));
  const provider = Option.getOrUndefined(yield* Effect.serviceOption(OnDemand));
  const scope = yield* Effect.scope;
  return Option.isNone(store) || Option.isNone(hosts)
    ? undefined
    : threadPortsRoutes({
        store: store.value,
        hosts: hosts.value,
        ownerOf: () => ownersOf(remote?.machines),
        inUse:
          provider === undefined
            ? undefined
            : toldNowAndThen((hostId) =>
                tellUse(
                  provider,
                  remote?.machines.known().find((machine) => machine.id === hostId),
                ).pipe(Effect.forkIn(scope), Effect.asVoid),
              ),
      });
});

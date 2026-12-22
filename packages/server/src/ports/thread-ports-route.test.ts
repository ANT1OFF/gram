import { createHash, randomBytes } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { createServer, type Server, type Socket as NetSocket } from "node:net";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { describe, expect, it } from "@effect/vitest";
import { HostId, LOCAL_HOST_ID, type Thread, type ThreadId } from "@gram/contracts";
import { HostFailed, type HostOpenPort } from "@gram/contracts/host";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { notePrivacy } from "../embedding/readable-by.ts";
import { hostLoopback } from "../host/loopback.ts";
import type { OwnerOf } from "../host/ownership.ts";
import type { HostLoopbackConnection } from "../host/protocol.ts";
import type { WorkerHost } from "../host/worker-host.ts";
import { authTarget } from "../http/auth-target.ts";
import type { Actor } from "../http/fronted-identity.ts";
import { HttpServer, HttpServerRequest, HttpServerResponse } from "../platform/unstable.ts";
import {
  THREAD_PORTS_CONNECT_PATH,
  THREAD_PORTS_PATH,
  threadPortsRoutes,
  WINDOW_BYTES,
} from "./thread-ports-route.ts";

const MACHINE = HostId.make("machine-1");
const ADA: Actor = { id: "ada", name: "Ada", role: "member" };
const GRACE: Actor = { id: "grace", name: "Grace", role: "member" };

const threadOn = (id: string, hostId: HostId, more: Record<string, unknown> = {}) =>
  ({ id: id as ThreadId, checkout: { path: `/work/${id}`, hostId }, ...more }) as unknown as Thread;

/** A TCP server on this machine's loopback, `answer`ing each connection, until the scope ends. */
const portServer = (answer: (socket: NetSocket) => void) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{ server: Server; port: number; sockets: Set<NetSocket> }>((resolve) => {
          const sockets = new Set<NetSocket>();
          const server = createServer({ allowHalfOpen: true }, (socket) => {
            sockets.add(socket);
            socket.on("close", () => sockets.delete(socket));
            socket.on("error", () => {});
            answer(socket);
          });
          server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            resolve({
              server,
              port: typeof address === "object" && address ? address.port : 0,
              sockets,
            });
          });
        }),
    ),
    ({ server, sockets }) =>
      Effect.promise(() => {
        for (const socket of sockets) socket.destroy();
        return new Promise<void>((resolve) => server.close(() => resolve()));
      }),
  );

interface World {
  readonly threads: ReadonlyArray<Thread>;
  /** What the machine answers for the folders it was asked about. */
  readonly open: (folders: ReadonlyArray<string>) => ReadonlyArray<HostOpenPort>;
  readonly ownerOf?: OwnerOf;
  readonly host?: Partial<WorkerHost>;
  readonly lifetimeMs?: number;
}

/** The routes on a real server over `world`; `x-actor` names who asks. */
const serving = (world: World) =>
  Effect.gen(function* () {
    const asked: Array<ReadonlyArray<string>> = [];
    const events: Array<Record<string, unknown>> = [];
    const tunnels = hostLoopback();
    const loopback: HostLoopbackConnection = {
      open: (id, address, port) => tunnels.open(id, address, port).pipe(Stream.mapError((e) => e)),
      send: tunnels.send,
      end: tunnels.end,
    };
    const host = {
      id: MACHINE,
      loopback,
      openPorts: (folders: ReadonlyArray<string>) =>
        Effect.sync(() => {
          asked.push(folders);
          return world.open(folders);
        }),
      ...world.host,
    } as unknown as WorkerHost;
    const routes = threadPortsRoutes({
      store: {
        getThread: (id: ThreadId) => {
          const thread = world.threads.find((each) => each.id === id);
          return thread === undefined ? Effect.fail(new Error("none")) : Effect.succeed(thread);
        },
        appendActorEvents: (entries: ReadonlyArray<Record<string, unknown>>) =>
          Effect.sync(() => void events.push(...entries)),
      } as never,
      hosts: {
        get: (id: HostId) =>
          id === MACHINE ? Effect.succeed(host) : Effect.fail(new Error("offline")),
      } as never,
      ownerOf: () => world.ownerOf ?? (() => undefined),
    });
    const app = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const target = authTarget(request.url);
      if (target === undefined) return HttpServerResponse.empty({ status: 403 });
      const actor = JSON.parse(request.headers["x-actor"] ?? "null") as Actor;
      return yield* routes(
        request,
        target,
        actor,
        world.lifetimeMs === undefined ? {} : { socketLifetimeMs: world.lifetimeMs },
      );
    });
    const context = yield* Layer.build(
      HttpServer.serve(app).pipe(
        Layer.provideMerge(NodeHttpServer.layer(createHttpServer, { host: "127.0.0.1", port: 0 })),
      ),
    );
    const address = Context.get(context, HttpServer.HttpServer).address;
    const port = "port" in address ? address.port : 0;

    const ask = (path: string, actor: Actor = ADA) =>
      Effect.promise(async () => {
        const response = await fetch(`http://127.0.0.1:${port}${path}`, {
          headers: { "x-actor": JSON.stringify(actor) },
        });
        return { status: response.status, body: await response.json() };
      });
    return { port, ask, asked, events };
  });

const connectPath = (thread: string, port: number | string) =>
  `${THREAD_PORTS_CONNECT_PATH}?thread=${thread}&port=${port}`;

/** One connection through the route, which acknowledges what it reads unless told not to. */
const dial = (serverPort: number, path: string, options: { actor?: Actor; took?: boolean } = {}) =>
  Effect.promise(
    () =>
      new Promise<{
        readonly socket: WebSocket;
        readonly got: { bytes: Buffer[]; length: number; ended: boolean };
        readonly closed: Promise<number>;
        readonly opened: boolean;
      }>((resolve) => {
        const socket = new (globalThis.WebSocket as unknown as new (
          url: string,
          init: { headers: Record<string, string> },
        ) => WebSocket)(`ws://127.0.0.1:${serverPort}${path}`, {
          headers: { "x-actor": JSON.stringify(options.actor ?? ADA) },
        });
        socket.binaryType = "arraybuffer";
        const got = { bytes: [] as Buffer[], length: 0, ended: false };
        const closed = new Promise<number>((done) =>
          socket.addEventListener("close", (event) => done(event.code)),
        );
        socket.addEventListener("message", (event) => {
          if (typeof event.data === "string") {
            if (event.data === "end") got.ended = true;
            return;
          }
          const bytes = Buffer.from(event.data as ArrayBuffer);
          got.bytes.push(bytes);
          got.length += bytes.length;
          if (options.took !== false) socket.send(`took ${got.length}`);
        });
        socket.addEventListener("open", () => resolve({ socket, got, closed, opened: true }));
        socket.addEventListener("error", () => resolve({ socket, got, closed, opened: false }));
      }),
  );

const sum = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

const until = (what: () => boolean) =>
  Effect.gen(function* () {
    while (!what()) yield* Effect.sleep("5 millis");
  }).pipe(Effect.timeout("10 seconds"), Effect.orDie);

const listOf = (thread: string) => `${THREAD_PORTS_PATH}?thread=${thread}`;

describe("a thread's open ports", () => {
  it.live("are listed for its folders on its own machine", () =>
    Effect.gen(function* () {
      const { ask, asked } = yield* serving({
        threads: [
          threadOn("one", MACHINE, {
            currentCheckout: { path: "/work/moved", hostId: MACHINE },
            extraCheckouts: [
              { path: "/work/beside", hostId: MACHINE },
              { path: "/work/not-there", hostId: "machine-2" },
            ],
          }),
        ],
        open: () => [{ port: 5173, command: "vite" }],
      });
      expect(yield* ask(listOf("one"))).toEqual({
        status: 200,
        body: { ports: [{ port: 5173, command: "vite" }] },
      });
      expect(asked).toEqual([["/work/one", "/work/moved", "/work/beside"]]);
    }).pipe(Effect.scoped),
  );

  it.live("are refused to whoever couldn't use a terminal there", () =>
    Effect.gen(function* () {
      const hers = threadOn("hers", MACHINE, { readableBy: "grace" });
      const { ask, asked } = yield* serving({
        threads: [
          threadOn("one", MACHINE),
          threadOn("here", LOCAL_HOST_ID),
          threadOn("away", HostId.make("machine-9")),
          hers,
        ],
        open: () => [{ port: 5173, command: "vite" }],
        ownerOf: (id: HostId) => (id === MACHINE ? "ada" : undefined),
      });
      const status = (thread: string, actor?: Actor) =>
        Effect.map(ask(listOf(thread), actor), (answer) => answer.status);
      expect(yield* status("one")).toBe(200);
      const before = asked.length;
      expect(yield* status("one", { ...ADA, role: "viewer" })).toBe(403);
      expect(yield* status("one", GRACE)).toBe(403);
      expect(yield* status("none")).toBe(404);
      expect(yield* status("here")).toBe(409);
      expect(yield* status("away")).toBe(409);
      expect((yield* ask(`${THREAD_PORTS_PATH}`)).status).toBe(404);
      expect((yield* ask(`${listOf("one")}&thread=one`)).status).toBe(404);
      // Her private thread is hidden from Ada, and its machine's ports are shut to Ada with it.
      notePrivacy(hers);
      expect(yield* status("hers")).toBe(404);
      expect(yield* status("one")).toBe(409);
      expect(asked.length).toBe(before);
    }).pipe(Effect.scoped),
  );

  it.live("need a host that lists them", () =>
    Effect.gen(function* () {
      const { ask } = yield* serving({
        threads: [threadOn("one", HostId.make("machine-old"))],
        open: () => [],
      });
      expect((yield* ask(listOf("one"))).status).toBe(409);
      const old = yield* serving({
        threads: [threadOn("two", MACHINE)],
        open: () => [],
        host: { openPorts: undefined },
      });
      const answer = yield* old.ask(listOf("two"), GRACE);
      expect(answer.status).toBe(409);
      expect(JSON.stringify(answer.body)).toContain("too old");
      const broken = yield* serving({
        threads: [threadOn("two", MACHINE)],
        open: () => [],
        host: {
          openPorts: () => Effect.fail(new HostFailed({ message: "spawn lsof /home/ada" })),
        },
      });
      const failed = yield* broken.ask(listOf("two"), GRACE);
      expect(failed.status).toBe(502);
      expect(JSON.stringify(failed.body)).toContain("couldn't say which ports");
      expect(JSON.stringify(failed.body)).not.toContain("lsof");
    }).pipe(Effect.scoped),
  );
});

// Grace's thread above is private from here on, so these connections are hers.
const asGrace = { actor: GRACE };

describe("a connection to one of them", () => {
  it.live("carries bytes both ways, and each side's end", () =>
    Effect.gen(function* () {
      const { port: at } = yield* portServer((socket) => {
        let heard = "";
        socket.on("data", (chunk) => (heard += chunk.toString()));
        socket.on("end", () => socket.end(`heard ${heard}`));
      });
      const { port, events } = yield* serving({
        threads: [threadOn("one", MACHINE)],
        open: () => [{ port: at, command: "vite" }],
      });
      for (let turn = 0; turn < 2; turn += 1) {
        const { socket, got, closed } = yield* dial(port, connectPath("one", at), asGrace);
        socket.send(Buffer.from("hel"));
        socket.send(Buffer.from("lo"));
        socket.send("end");
        expect(yield* Effect.promise(() => closed)).toBe(1000);
        expect(Buffer.concat(got.bytes).toString()).toBe("heard hello");
        expect(got.ended).toBe(true);
      }
      // The two are one entry in the record.
      expect(events).toEqual([
        expect.objectContaining({
          action: "thread.ports.connect",
          threadId: "one",
          actor: { id: "grace", name: "Grace", role: "member" },
          data: { threadId: "one", port: at },
        }),
      ]);
    }).pipe(Effect.scoped),
  );

  it.live("carries a large answer whole, holding what isn't taken", () =>
    Effect.gen(function* () {
      const answer = randomBytes(8 * 1024 * 1024);
      const { port: at } = yield* portServer((socket) => socket.end(answer));
      const { port } = yield* serving({
        threads: [threadOn("one", MACHINE)],
        open: () => [{ port: at, command: "vite" }],
      });
      const whole = yield* dial(port, connectPath("one", at), asGrace);
      expect(yield* Effect.promise(() => whole.closed)).toBe(1000);
      expect(sum(Buffer.concat(whole.got.bytes))).toBe(sum(answer));

      const held = yield* dial(port, connectPath("one", at), { ...asGrace, took: false });
      yield* until(() => held.got.length >= WINDOW_BYTES);
      yield* Effect.sleep("200 millis");
      expect(held.got.length).toBeLessThan(WINDOW_BYTES + 64 * 1024);
      held.socket.send(`took ${held.got.length + 1}`);
      expect(yield* Effect.promise(() => held.closed)).toBe(1008);
    }).pipe(Effect.scoped),
  );

  it.live("closes the port's side when the caller goes, and ends with the sign-in", () =>
    Effect.gen(function* () {
      const { port: at, sockets } = yield* portServer((socket) => {
        socket.on("end", () => socket.end());
        socket.resume();
      });
      const { port } = yield* serving({
        threads: [threadOn("one", MACHINE)],
        open: () => [{ port: at, command: "vite" }],
        lifetimeMs: 1_500,
      });
      const left = yield* dial(port, connectPath("one", at), asGrace);
      yield* until(() => sockets.size === 1);
      left.socket.close();
      yield* until(() => sockets.size === 0);
      const kept = yield* dial(port, connectPath("one", at), asGrace);
      yield* until(() => sockets.size === 1);
      yield* Effect.promise(() => kept.closed);
      yield* until(() => sockets.size === 0);
    }).pipe(Effect.scoped),
  );

  it.live("is refused for a port that isn't the thread's, though something listens on it", () =>
    Effect.gen(function* () {
      const { port: at, sockets } = yield* portServer(() => {});
      let open: ReadonlyArray<HostOpenPort> = [];
      const { port, ask } = yield* serving({
        threads: [threadOn("one", MACHINE)],
        open: () => open,
      });
      expect((yield* dial(port, connectPath("one", at), asGrace)).opened).toBe(false);
      expect(sockets.size).toBe(0);
      for (const bad of ["80", "0", "70000", "5173x", "", "1e4", "05173"])
        expect([bad, (yield* ask(connectPath("one", bad), GRACE)).status]).toEqual([bad, 400]);
      // One opened since the last listing is found.
      open = [{ port: at, command: "vite" }];
      expect((yield* dial(port, connectPath("one", at), asGrace)).opened).toBe(true);
    }).pipe(Effect.scoped),
  );
});

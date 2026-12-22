import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GramRpcs, type HostId, ThreadId } from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import type { RpcClientError } from "effect/rpc/RpcClientError";
import type * as Scope from "effect/Scope";
import { ServerConfig } from "../config.ts";
import { gitPlatformTest } from "../git/platform.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { HttpServer, RpcClient, RpcSerialization, Socket } from "../platform/unstable.ts";
import { makeFakeAgentAdapter } from "../runtime/fake-agent.ts";
import { TurnHooks } from "../runtime/hooks.ts";
import { TEST_CONFIG, waitFor } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { IDENTITY_HEADER } from "./fronted-identity.ts";
import { makeTestProxy } from "./fronted-identity.testing.ts";
import { generateHostKey, hostIdOf } from "../host/machine-keys.ts";
import { privateJsonFile } from "./remote-sessions.ts";
import { LaunchToken, serverPort, ServerLayer } from "./server.ts";

export const proxy = makeTestProxy();

export const PROFILE_THREAD = "6b1d2a90-3c4e-4f5a-8b6c-7d8e9f0a1b2c";
export const OTHER_PROFILE_THREAD = "6b1d2a90-3c4e-4f5a-8b6c-7d8e9f0a1b2d";
export const WAITING_PROFILE_THREAD = "6b1d2a90-3c4e-4f5a-8b6c-7d8e9f0a1b2e";

/** The event sink's receiver: every event the server sends it, in order. */
export const sunk: Array<{ type: string; data: Record<string, unknown> }> = [];
export const sinkPort = await new Promise<number>((resolve) => {
  const receiver = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
    req.on("end", () => {
      const batch = JSON.parse(text) as { events: Array<{ seq: number } & (typeof sunk)[number]> };
      for (const event of batch.events) if (event.seq === sunk.length + 1) sunk.push(event);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ack: sunk.length }));
    });
  });
  receiver.unref();
  receiver.listen(0, "127.0.0.1", () => resolve((receiver.address() as { port: number }).port));
});

/** Each server's own data folder, removed when the file's tests end. */
export const dataDirs: string[] = [];

/** A host provider: every start or stop the server asks of it, in order. */
export const provided: Array<{ path: string; body: Record<string, unknown> }> = [];
export const providerPort = await new Promise<number>((resolve) => {
  const receiver = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
    req.on("end", () => {
      provided.push({ path: req.url ?? "", body: JSON.parse(text) as Record<string, unknown> });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ hostKey: "personal:ws:user-ada" }));
    });
  });
  receiver.unref();
  receiver.listen(0, "127.0.0.1", () => resolve((receiver.address() as { port: number }).port));
});

/**
 * A server of its own. `seed` writes what its data folder holds before it starts, such as machines
 * from an older build. The folder is one this user can write, as a start from a profile writes there.
 */
export const server = (
  embedding: boolean,
  socketLifetimeMs?: number,
  onDemand = false,
  seed?: (dataDir: string) => void,
) => {
  const dataDir = mkdtempSync(join(tmpdir(), "gram-fronted-data-"));
  dataDirs.push(dataDir);
  seed?.(dataDir);
  return ServerLayer.pipe(
    Layer.provideMerge(makeFakeAgentAdapter({ reply: "echo" })),
    Layer.provide(TurnHooks.layerNoop),
    Layer.provide(gitPlatformTest()),
    Layer.provide(
      ServerConfig.layer({
        ...TEST_CONFIG,
        dataDir,
        frontedIdentity: {
          ...proxy.config,
          ...(socketLifetimeMs === undefined ? {} : { socketLifetimeMs }),
        },
        embedding,
        eventSink: { url: `http://127.0.0.1:${sinkPort}/events` },
        ...(onDemand
          ? {
              embed: {
                repoEvents: "poll" as const,
                inboundToken: "i".repeat(40),
                hostProvider: { url: `http://127.0.0.1:${providerPort}`, token: "p".repeat(40) },
              },
            }
          : {}),
      }),
    ),
    Layer.orDie,
  );
};

export const info = Effect.gen(function* () {
  const { token, cookie, originKey } = yield* LaunchToken;
  return { port: serverPort(yield* HttpServer.HttpServer), token, cookie, originKey };
});

/** A plain request to the server, as the proxy (or anyone who reached the port) would send it. */
export const get = (port: number, path: string, headers: Record<string, string> = {}) =>
  Effect.promise(
    () =>
      new Promise<{ status: number; body: string; setCookie: string }>((resolve, reject) => {
        const req = httpRequest({ host: "127.0.0.1", port, path, headers, agent: false }, (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => (body += chunk));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              body,
              setCookie: res.headers["set-cookie"]?.[0] ?? "",
            }),
          );
        });
        req.on("error", reject);
        req.end();
      }),
  );

/** A POST of `body`, as the proxy would pass it on. */
export const post = (
  port: number,
  path: string,
  body: string,
  headers: Record<string, string> = {},
) =>
  Effect.promise(
    () =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = httpRequest(
          {
            host: "127.0.0.1",
            port,
            path,
            method: "POST",
            agent: false,
            headers: {
              "content-type": "application/json",
              "content-length": String(Buffer.byteLength(body)),
              ...headers,
            },
          },
          (res) => {
            let text = "";
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => (text += chunk));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
          },
        );
        req.on("error", reject);
        req.end(body);
      }),
  );

/** The status a WebSocket upgrade of `/ws` gets: 101 when accepted. */
export const upgrade = (port: number, headers: Record<string, string>) =>
  Effect.promise(
    () =>
      new Promise<number>((resolve, reject) => {
        const req = httpRequest({
          host: "127.0.0.1",
          port,
          path: "/ws",
          agent: false,
          headers: {
            connection: "Upgrade",
            upgrade: "websocket",
            "sec-websocket-version": "13",
            "sec-websocket-key": randomBytes(16).toString("base64"),
            ...headers,
          },
        });
        req.on("upgrade", (_res, socket) => {
          socket.destroy();
          resolve(101);
        });
        req.on("response", (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on("error", reject);
        req.end();
      }),
  );

/** A client of the whole contract. */
export type GramClient = RpcClient.FromGroup<typeof GramRpcs, RpcClientError>;

/** An RPC client whose connection carries `headers`, living in the caller's scope. */
export const client = (
  port: number,
  headers: Record<string, string>,
): Effect.Effect<GramClient, never, Scope.Scope> =>
  Effect.gen(function* () {
    const protocol = yield* Layer.build(
      RpcClient.layerProtocolSocket().pipe(
        Layer.provide(Socket.layerWebSocket(`ws://127.0.0.1:${port}/ws`)),
        Layer.provide(
          Layer.succeed(Socket.WebSocketConstructor)(
            (url) =>
              new (globalThis.WebSocket as unknown as new (
                url: string,
                init: { headers: Record<string, string> },
              ) => globalThis.WebSocket)(url, { headers }),
          ),
        ),
        Layer.provide(RpcSerialization.layerJson),
      ),
    );
    return yield* RpcClient.make(GramRpcs).pipe(Effect.provideContext(protocol));
  });

/** The client of a person the proxy signed in. */
export const as = (port: number, claims: Record<string, unknown>): ReturnType<typeof client> =>
  client(port, { [IDENTITY_HEADER]: proxy.statement(claims) });

/** Why a call was refused outright, as the server said it. */
export const refusal = <A, E, R>(call: Effect.Effect<A, E, R>) =>
  Effect.map(Effect.exit(call), (exit) =>
    Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "the call went through",
  );

/** A folder of its own for a thread, removed when the file's tests end. */
export const lineageFolder = (dirs: Array<string>) => {
  const made = mkdtempSync(join(tmpdir(), "gram-fronted-lineage-"));
  dirs.push(made);
  return made;
};

/** A thread of Grace's, as an embedder's start places it on `hostId`. */
export const placedOn = (port: number, hostId: HostId) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const runtimes = yield* ThreadRuntimes;
    const graceClient = yield* as(port, grace);
    const created = yield* graceClient["thread.create"]({
      projectRoot: lineageFolder(dataDirs),
      checkout: { kind: "current" },
    });
    yield* waitFor(
      "the session",
      runtimes.session(created.id).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      ),
    );
    yield* store.updateThread(created.id, (thread) => ({
      ...thread,
      checkout: { ...thread.checkout, hostId },
    }));
    return created.id;
  });
/** What a member's changes to `threadId` on `hostId` were each told. */
export const tried = (member: GramClient, threadId: ThreadId, hostId: HostId) =>
  Effect.gen(function* () {
    const calls = {
      send: member["thread.send"]({
        threadId,
        input: { text: "take it over" },
        clientMessageId: `try-${randomBytes(4).toString("hex")}`,
      }),
      fork: member["thread.fork"]({ threadId, fromMessageId: "m-0" as never }),
      restart: member["thread.restartSession"]({ threadId }),
      threadTerminal: member["terminal.open"]({ threadId, cols: 80, rows: 24 }),
      signIn: member["terminal.open"]({ signIn: hostId, cols: 80, rows: 24 }),
    };
    const told: Record<string, string> = {};
    for (const [name, call] of Object.entries(calls))
      told[name] = yield* refusal(call as Effect.Effect<unknown, unknown>);
    return told;
  });

/** An on-demand host from a build that took one with no owner, as its data folder kept it. */
export const ownerlessKey = generateHostKey().publicKey;
export const OWNERLESS_HOST = hostIdOf(ownerlessKey);
export const seedOwnerlessHost = (dataDir: string) =>
  privateJsonFile(dataDir, "provisioned-hosts.json", 256 * 1024).write({
    version: 1,
    machines: [
      {
        id: OWNERLESS_HOST,
        name: "old-run-box",
        platform: "linux",
        publicKey: ownerlessKey,
        joinedAt: 1,
        confirmedAt: 1,
        kind: "provisioned",
        onDemand: "thread",
      },
    ],
  });

export const ada = { sub: "user-ada", name: "Ada", role: "member" };
export const grace = { sub: "user-grace", name: "Grace", role: "member" };
export const vera = { sub: "user-vera", name: "Vera", role: "viewer" };

/** A saved grid of two panes side by side, the right one focused. */
export const grid = (...panes: ReadonlyArray<string>) => ({
  preset: "2c" as const,
  panes: panes.map((id) => ThreadId.make(id)),
  focused: 1,
});

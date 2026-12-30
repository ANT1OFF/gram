// What the tests of a headless control plane share: the whole server, started headless with the
// hosted features on, and a machine that joins it over the host protocol as `gram-host` does (a
// join link, a confirmed key, a signed WebSocket dial) and serves the real host parts over the
// fake agent.

import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { join } from "node:path";
import * as NodeWS from "@effect/platform-node/NodeWS";
import type { RemoteAppTools } from "@gram/agents";
import { captureLogs } from "@gram/agents/testing/logs";
import { expect } from "@effect/vitest";
import { GramRpcs, HOST_PROTOCOL_VERSION, HostId } from "@gram/contracts";
import { Proc, ProcLive, Worktrees, WorktreesLive } from "@gram/git";
import type * as Context from "effect/Context";
import type { RpcClientError } from "effect/rpc/RpcClientError";
import type * as Scope from "effect/Scope";
import type { ThreadStore } from "../../persistence/thread-store.ts";
import type { ThreadRuntimes } from "../../runtime/thread-runtimes.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ServerConfig } from "../../config.ts";
import { gitPlatformTest } from "../../git/platform.ts";
import { makeRepo, removeDirStrict, run, tempDir } from "../../git/test-repo.ts";
import { ORIGIN_KEY_HEADER } from "../../http/auth.ts";
import { LaunchToken, ServerLayer, serverPort } from "../../http/server.ts";
import {
  HttpServer,
  type Rpc,
  RpcClient,
  type RpcGroup,
  RpcSerialization,
  Socket,
} from "../../platform/unstable.ts";
import { AgentHosts } from "../../runtime/agent-hosts.ts";
import { type FakeAgentControl, makeFakeAgentAdapter } from "../../runtime/fake-agent.ts";
import { TurnHooks } from "../../runtime/hooks.ts";
import { TEST_CONFIG } from "../../runtime/test-harness.ts";
import { hostStatusOf } from "../claude-sign-in.ts";
import { codexStatusOf } from "../codex-on-host.ts";
import { cloneWorktrees } from "../clone-worktrees.ts";
import { attachmentsOnHost, fileReadsOn } from "../file-reads.ts";
import { filesOn } from "../files.ts";
import { foldersOn, gatedSessions } from "../folders.ts";
import { gitOn } from "../git.ts";
import {
  generateHostKey,
  HOST_CONNECT_PATH,
  HOST_MCP_PATH,
  privateKeyFrom,
  signedConnectHeaders,
} from "../machine-keys.ts";
import { HOST_FEATURES, HOST_SERVES, type HostService, serveHost } from "../protocol.ts";
import { appToolsAt } from "../remote-app-tools.ts";
import { reposOn } from "../repos.ts";
import { jobsOn } from "../jobs.ts";
import { sessionsOnHost } from "../sessions.ts";
import { terminalsOnHost } from "../terminals.ts";
import { threadPlacesOnHost } from "../thread-places.ts";

/** The address the machine joins and dials: the server's own, as it is reached over a tailnet. */
export const ORIGIN = "https://device.tail123.ts.net:9443";
export const HOST = "device.tail123.ts.net:9443";
/** The project's remote, which the machine clones; really a bare repository in a temp folder. */
export const REMOTE = "https://git.example.test/acme/widgets.git";
export const MACHINE_NAME = "build box";

/** A folder of the test file's own, which it removes with `removeDir` when it is done. */
export const dir = tempDir();

export const removeDir = () => removeDirStrict(dir);

interface RawResponse {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

export const raw = (
  port: number,
  options: { path: string; method?: string; headers?: Record<string, string>; body?: string },
) =>
  Effect.promise(
    () =>
      new Promise<RawResponse>((resolve, reject) => {
        const req = httpRequest(
          {
            host: "127.0.0.1",
            port,
            path: options.path,
            method: options.method ?? "GET",
            headers: options.headers,
            agent: false,
          },
          (res) => {
            let body = "";
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => (body += chunk));
            res.on("end", () =>
              resolve({ status: res.statusCode ?? 0, headers: res.headers, body }),
            );
          },
        );
        req.on("error", reject);
        req.end(options.body);
      }),
  );

/** An RPC client of the app, as its window is: over `/ws` with the launch cookie. */
export const appClient = <Rpcs extends Rpc.Any>(
  group: RpcGroup.RpcGroup<Rpcs>,
  port: number,
  cookie: string,
  key: string,
) =>
  Effect.gen(function* () {
    const protocol = yield* Layer.build(
      RpcClient.layerProtocolSocket().pipe(
        Layer.provide(
          Socket.layerWebSocket(`ws://127.0.0.1:${port}/ws`, {
            headers: { cookie, [ORIGIN_KEY_HEADER]: key },
          }),
        ),
        Layer.provide(NodeWS.layerWebSocketConstructor),
        Layer.provide(RpcSerialization.layerJson),
      ),
    );
    return yield* RpcClient.make(group).pipe(Effect.provideContext(protocol));
  });

/** The project as the control plane keeps it, and the bare repository its remote really is. */
export const makeProject = (name = "control-plane") => {
  const root = makeRepo(join(dir, name));
  const bare = join(dir, `${name}-widgets.git`);
  run(dir, "clone", "--quiet", "--bare", root, bare);
  run(root, "remote", "add", "origin", REMOTE);
  return {
    root,
    /** What the machine's git runs with, so the remote's URL reaches the bare repository. */
    env: {
      GIT_ALLOW_PROTOCOL: "https:ssh:file",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.file://${bare}.insteadOf`,
      GIT_CONFIG_VALUE_0: REMOTE,
    },
  };
};

/**
 * A joined machine's host as `gram-host run` builds it, from the same parts, in folders of its
 * own: its sessions are the fake agent's, its app tools are reached at the server's `/host/mcp`.
 * `tools` collects each session's app tools as it opens, in order.
 */
export const machineService = (
  hostId: HostId,
  port: number | (() => number),
  env: Readonly<Record<string, string>>,
  tools: Array<RemoteAppTools>,
  name = "machine",
  diskId: string = randomUUID(),
) =>
  Effect.gen(function* () {
    const proc = yield* Proc;
    const agents = yield* AgentHosts;
    const home = join(dir, name);
    const repos = join(home, "repos");
    mkdirSync(repos, { recursive: true });
    const folders = foldersOn(proc, { home, hostHome: home, hostRepos: repos, agentHomes: [] });
    const sessions = yield* sessionsOnHost(agents.get, (endpoint) =>
      // The tailnet address is this test's loopback port, named as the machine names it.
      appToolsAt({
        ...endpoint,
        url: `http://127.0.0.1:${typeof port === "number" ? port : port()}${HOST_MCP_PATH}`,
        headers: { ...endpoint.headers, host: HOST },
      }).pipe(Effect.tap((opened) => Effect.sync(() => void tools.push(opened)))),
    );
    const service: HostService = {
      hello: {
        protocol: HOST_PROTOCOL_VERSION,
        hostId,
        capabilities: HOST_SERVES,
        features: HOST_FEATURES,
        platform: process.platform,
        pid: process.pid,
        diskId,
        bootId: randomUUID(),
      },
      files: filesOn(proc),
      folders,
      reads: fileReadsOn(proc),
      attachments: yield* attachmentsOnHost(join(home, "attachments")),
      threadPlaces: threadPlacesOnHost(proc, repos),
      repos: reposOn(proc, repos, env),
      worktrees: cloneWorktrees(proc, yield* Worktrees, env),
      git: gitOn(proc),
      terminals: yield* terminalsOnHost,
      sessions: gatedSessions(sessions, folders.gate),
      jobs: yield* jobsOn(sessions, folders.gate, []),
      scan: Effect.succeed({ listening: new Map(), children: new Map() }),
      status: hostStatusOf(
        Effect.succeed("signedIn" as const),
        // Its tools are found whatever this machine has installed.
        FOUND,
        agents.get("claude").pipe(
          Effect.flatMap((host) => host.listModels()),
          Effect.orElseSucceed(() => undefined),
        ),
        // Its Codex, as `gram-host run` reports it, over the fake.
        codexStatusOf(agents.get("codex"), FOUND),
      ),
    };
    return { service, repos };
  });

/** A login shell on the machine that finds every tool, whatever this machine has installed. */
export const FOUND = () => Promise.resolve({ code: 0, stdout: "1.0.0\n" });

interface ListedMachine {
  id: string;
  name: string;
  onlineSince?: number;
  models?: unknown;
  codex?: { signIn: string; models?: ReadonlyArray<{ id: string }> };
}

/** The server's machines as `/machines/list` gives them. */
export const listMachines = (port: number, headers: Record<string, string>) =>
  Effect.map(
    raw(port, { path: "/machines/list", method: "POST", headers }),
    (response): ReadonlyArray<ListedMachine> =>
      (JSON.parse(response.body) as { machines?: ReadonlyArray<ListedMachine> }).machines ?? [],
  );

/** Whether whoever runs the machines is told this one is wanted, so that they start it. */
export const isWanted = (port: number, headers: Record<string, string>, hostId: HostId) =>
  Effect.map(
    raw(port, { path: "/machines/stop/status", method: "POST", headers, body: "{}" }),
    (response) =>
      (
        JSON.parse(response.body) as { machines: ReadonlyArray<{ id: string; wanted: boolean }> }
      ).machines.some((each) => each.id === hostId && each.wanted),
  );

/**
 * A machine joining the server at `port` as `gram-host join` does, the user confirming its key,
 * and its host dialling in as `gram-host run` does, over `agents`.
 */
export const joinMachine = (
  port: number,
  local: Record<string, string>,
  project: { readonly env: Readonly<Record<string, string>> },
  agents: Context.Context<AgentHosts | FakeAgentControl>,
  name: string,
) =>
  Effect.gen(function* () {
    const link = yield* raw(port, { path: "/machines/join-link", method: "POST", headers: local });
    expect(link.status).toBe(200);
    const code = new URLSearchParams(
      new URL((JSON.parse(link.body) as { url: string }).url).hash.slice(1),
    ).get("code")!;
    const key = generateHostKey();
    const joined = yield* raw(port, {
      path: "/host/join",
      method: "POST",
      headers: { host: HOST, "content-type": "application/json" },
      body: JSON.stringify({
        code,
        name,
        platform: process.platform,
        publicKey: key.publicKey,
      }),
    });
    expect(joined.status).toBe(200);
    const hostId = HostId.make((JSON.parse(joined.body) as { hostId: string }).hostId);
    const confirmed = yield* raw(port, {
      path: "/machines/confirm",
      method: "POST",
      headers: local,
      body: JSON.stringify({ id: hostId }),
    });
    expect(confirmed.status).toBe(200);
    const tools: Array<RemoteAppTools> = [];
    const machine = yield* machineService(hostId, port, project.env, tools, name).pipe(
      Effect.provideContext(agents),
      Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive))),
    );
    const socket = yield* Socket.makeWebSocket(`ws://127.0.0.1:${port}${HOST_CONNECT_PATH}`, {
      headers: {
        ...signedConnectHeaders(privateKeyFrom(key.privateKeyPem), ORIGIN, hostId, Date.now()),
        host: HOST,
      },
      openTimeout: "15 seconds",
    } as never).pipe(Effect.provide(NodeWS.layerWebSocketConstructor));
    yield* Effect.forkScoped(serveHost(socket, machine.service));
    return { hostId, machine, tools };
  });

/** The first Gram's machine, joined and confirmed, whose host outlives that Gram. */
export const joinedMachine = (port: number, local: Record<string, string>) =>
  Effect.gen(function* () {
    const link = yield* raw(port, { path: "/machines/join-link", method: "POST", headers: local });
    const code = new URLSearchParams(
      new URL((JSON.parse(link.body) as { url: string }).url).hash.slice(1),
    ).get("code")!;
    const key = generateHostKey();
    const joined = yield* raw(port, {
      path: "/host/join",
      method: "POST",
      headers: { host: HOST, "content-type": "application/json" },
      body: JSON.stringify({
        code,
        name: "lasting box",
        platform: process.platform,
        publicKey: key.publicKey,
      }),
    });
    const hostId = HostId.make((JSON.parse(joined.body) as { hostId: string }).hostId);
    const confirmed = yield* raw(port, {
      path: "/machines/confirm",
      method: "POST",
      headers: local,
      body: JSON.stringify({ id: hostId }),
    });
    expect(confirmed.status).toBe(200);
    return { hostId, key };
  });

/** `service` dialling the Gram at `port`, for as long as the scope stays open. */
export const dialIn = (
  port: number,
  { hostId, key }: { readonly hostId: HostId; readonly key: ReturnType<typeof generateHostKey> },
  service: HostService,
) =>
  Effect.gen(function* () {
    const socket = yield* Socket.makeWebSocket(`ws://127.0.0.1:${port}${HOST_CONNECT_PATH}`, {
      headers: {
        ...signedConnectHeaders(privateKeyFrom(key.privateKeyPem), ORIGIN, hostId, Date.now()),
        host: HOST,
      },
      openTimeout: "15 seconds",
    } as never).pipe(Effect.provide(NodeWS.layerWebSocketConstructor));
    yield* Effect.forkScoped(serveHost(socket, service));
  });

export interface RunningGram {
  readonly context: Context.Context<ThreadStore | ThreadRuntimes>;
  readonly port: number;
  readonly local: Record<string, string>;
  readonly app: RpcClient.FromGroup<typeof GramRpcs, RpcClientError>;
}

/** A headless Gram over `dataDir` with its app client, until the scope closes. */
export const runningGram = (
  dataDir: string,
  machineWaitMs?: number,
  continueCutTurns?: boolean,
): Effect.Effect<RunningGram, Layer.Error<typeof ServerLayer>, Scope.Scope> =>
  Effect.gen(function* () {
    const serverAgents = yield* Layer.build(makeFakeAgentAdapter());
    const context = yield* Layer.build(
      headlessServer(serverAgents, {
        dataDir,
        databaseFile: join(dataDir, "gram.db"),
        embedding: true,
        ...(machineWaitMs === undefined ? {} : { machineWaitMs }),
        ...(continueCutTurns === undefined ? {} : { continueCutTurns }),
      }),
    );
    const { port, token } = yield* Effect.gen(function* () {
      return {
        port: serverPort(yield* HttpServer.HttpServer),
        token: (yield* LaunchToken).token,
      };
    }).pipe(Effect.provideContext(context));
    const booted = yield* raw(port, { path: `/?boot=${token}` });
    const cookie = booted.headers["set-cookie"]?.[0]?.split(";")[0] ?? "";
    const pageKey = String(booted.headers.location).split("#gram-key=")[1] ?? "";
    const local = {
      cookie,
      [ORIGIN_KEY_HEADER]: pageKey,
      origin: `http://127.0.0.1:${port}`,
      "content-type": "application/json",
    };
    const app = yield* appClient(GramRpcs, port, cookie, pageKey);
    return { context, port, local, app };
  });

/** The whole server, headless, over `agents` (which it must never ask for a session). */
export const headlessServer = (
  agents: Context.Context<AgentHosts | FakeAgentControl>,
  config: {
    readonly dataDir: string;
    readonly databaseFile?: string;
    readonly machineWaitMs?: number;
    readonly embedding?: boolean;
    readonly continueCutTurns?: boolean;
  },
): Layer.Layer<Layer.Success<typeof ServerLayer>, Layer.Error<typeof ServerLayer>> =>
  ServerLayer.pipe(
    Layer.provide(Layer.succeedContext(agents)),
    Layer.provide(TurnHooks.layerNoop),
    Layer.provide(gitPlatformTest()),
    Layer.provide(
      ServerConfig.layer({ ...TEST_CONFIG, ...config, remoteOrigin: ORIGIN, headless: true }),
    ),
    Layer.provideMerge(captureLogs({ printWarnings: false }).layer),
  );

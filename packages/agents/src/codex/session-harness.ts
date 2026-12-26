import { codexUsage } from "../testing/subscription-limit-shapes.ts";
import { AgentUnavailable, ThreadId, type CodexHome } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { GatewayKeyProvider } from "../gateway.ts";
import type { AgentSession, OpenSessionOptions, OutwardGate } from "../host.ts";
import type { ServerNotification } from "./protocol/ServerNotification.ts";
import type { ServerRequest } from "./protocol/ServerRequest.ts";
import { CodexRpcError, type CodexMethods, type CodexRpc } from "./rpc.ts";
import { CodexServers, type CodexListener } from "./servers.ts";
import { CodexHost, CodexHostLayer } from "./session.ts";
import { profile } from "./session-fixtures.ts";

/** The fake Codex app-server `session.test.ts` drives the Codex adapter with. */
export const thread = (id: string, cwd: string, extra: Record<string, unknown> = {}) => ({
  id,
  cwd,
  preview: `prompt ${id}`,
  name: null,
  parentThreadId: null,
  ephemeral: false,
  updatedAt: 100,
  gitInfo: null,
  ...extra,
});

/** A stored thread as the fake serves it to `thread/read` and `thread/turns/list`. */
export interface StoredThread {
  readonly cwd: string;
  readonly parentThreadId?: string;
  /** Pages of turns, in the order `thread/turns/list` hands them out. */
  readonly pages: ReadonlyArray<ReadonlyArray<unknown>>;
}

export const harness = (
  options: {
    readonly homes?: ReadonlyArray<CodexHome>;
    /** The host's ids, "id-1" each by default. */
    readonly newId?: () => string;
    readonly cliVersion?: string | null;
    readonly gateReady?: boolean;
    readonly nativeGateReady?: boolean;
    /** Each home's stored threads by id; asked of whichever home's history server was taken last. */
    readonly stored?: Partial<Record<CodexHome, Record<string, StoredThread>>>;
    /** A second `thread/list` page, behind the cursor the first one then hands out. */
    readonly olderThreads?: ReadonlyArray<unknown>;
    /** Homes of app-servers already running besides the one `acquire` hands out. */
    readonly alsoRunning?: ReadonlyArray<CodexHome>;
    /** The other running app-servers refuse every request with this. */
    readonly othersFailWith?: string;
    /** What `mcpServerStatus/list` answers in place of the default mix. */
    readonly statuses?: ReadonlyArray<unknown>;
    /** What `config/read` answers with as `config`, in place of the default servers. */
    readonly config?: Record<string, unknown>;
    /** What `config/read` answers with as `layers` when asked for them. */
    readonly layers?: ReadonlyArray<unknown> | null;
    readonly reload?: Effect.Effect<void, CodexRpcError>;
    readonly account?: "signedOut" | "chatgpt" | "apiKey" | "localProvider";
    readonly modelPages?: ReadonlyArray<ReadonlyArray<Record<string, unknown>>>;
    readonly modelListErrorAt?: number;
    readonly steerFailure?: string;
    readonly respond?: Effect.Effect<void>;
    readonly repeatModelCursor?: boolean;
    readonly machineHolds?: boolean;
  } = {},
) => {
  const calls: Array<[string, unknown]> = [];
  const otherCalls: Array<[CodexHome, string, unknown]> = [];
  const responses: Array<[unknown, unknown]> = [];
  const acquired: Array<string> = [];
  const homes: Array<CodexHome> = [];
  const historyHomes: Array<CodexHome> = [];
  const openings: Array<[CodexHome, OutwardGate | undefined]> = [];
  let listener: CodexListener | undefined;
  const holds = { count: 0 };
  const retires = { count: 0 };
  const results: { [M in keyof CodexMethods]?: (params: CodexMethods[M][0]) => unknown } = {
    "thread/start": () => ({ thread: { id: "thr_1" }, model: "gpt-5.5" }),
    "thread/resume": (p) => ({ thread: { id: p.threadId }, model: "gpt-5.5" }),
    "thread/fork": () => ({ thread: { id: "thr_fork" }, model: "gpt-5.5" }),
    "skills/list": () => ({
      data: [
        {
          cwd: "/repo",
          skills: [
            {
              name: "ship-it",
              description: "Ships it",
              path: "/repo/.agents/skills/ship-it/SKILL.md",
              scope: "repo",
              enabled: true,
            },
            {
              name: "ship-it",
              description: "Shadowed",
              path: "/home/.agents/skills/ship-it/SKILL.md",
              scope: "user",
              enabled: true,
            },
            {
              name: "off",
              description: "Disabled",
              path: "/home/.agents/skills/off/SKILL.md",
              scope: "user",
              enabled: false,
            },
          ],
          errors: [],
        },
      ],
    }),
    "thread/compact/start": () => ({}),
    "thread/turns/list": (p) => {
      const stored = options.stored?.[historyHomes.at(-1) ?? "user"]?.[p.threadId];
      if (stored === undefined) {
        return { data: [{ id: "turn_1" }, { id: "turn_2" }, { id: "turn_3" }] };
      }
      const page = Number(p.cursor ?? 0);
      return {
        data: stored.pages[page],
        nextCursor: page + 1 < stored.pages.length ? String(page + 1) : null,
      };
    },
    "thread/read": (p) => {
      const stored = options.stored?.[historyHomes.at(-1) ?? "user"]?.[p.threadId];
      if (stored === undefined) throw new Error(`thread not loaded: ${p.threadId}`);
      return {
        thread: thread(p.threadId, stored.cwd, { parentThreadId: stored.parentThreadId ?? null }),
      };
    },
    "thread/revert": () => ({}),
    "turn/start": () => ({ turn: { id: "turn_9" } }),
    "turn/steer": () => {
      if (options.steerFailure !== undefined) throw new Error(options.steerFailure);
      return { turnId: "turn_9" };
    },
    "turn/interrupt": () => ({}),
    "account/rateLimits/read": () => codexUsage,
    "account/read": () => ({
      account:
        options.account === "signedOut" || options.account === "localProvider"
          ? null
          : options.account === "apiKey"
            ? { type: "apiKey" }
            : { type: "chatgpt", email: null, planType: "plus" },
      requiresOpenaiAuth: options.account !== "localProvider",
      workspaceRouting: null,
    }),
    "model/list": (p) => {
      const page = Number(p.cursor ?? "0");
      if (page === options.modelListErrorAt) throw new Error("synthetic discovery failure");
      return options.modelPages === undefined
        ? {
            data: [
              {
                id: "gpt-6",
                displayName: "GPT-6",
                description: "Capable",
                hidden: false,
                isDefault: true,
                supportedReasoningEfforts: [
                  { reasoningEffort: "low" },
                  { reasoningEffort: "high" },
                ],
              },
              {
                id: "secret",
                displayName: "Hidden",
                description: "",
                hidden: true,
                isDefault: false,
                supportedReasoningEfforts: [],
              },
            ],
            nextCursor: null,
          }
        : {
            data: options.modelPages[page],
            nextCursor: options.repeatModelCursor
              ? "0"
              : page + 1 < options.modelPages.length
                ? String(page + 1)
                : null,
          };
    },
    "thread/list": (p) =>
      p.cursor === "older"
        ? { data: options.olderThreads, nextCursor: null }
        : {
            data: [
              thread("thr_old", "/repo", { updatedAt: 10 }),
              thread("thr_new", "/repo/", { updatedAt: 20, name: "Named" }),
              thread("thr_child", "/repo", { parentThreadId: "thr_new" }),
              thread("thr_elsewhere", "/other"),
            ],
            nextCursor: options.olderThreads === undefined ? null : "older",
          },
    "thread/delete": () => ({}),
    "mcpServerStatus/list": () => ({
      data: options.statuses ?? [
        {
          name: "docs",
          runtimeStatus: "disabled",
          toolsError: null,
          pluginId: null,
          authStatus: "oAuth",
        },
        { name: "gram", runtimeStatus: "connected", toolsError: null, pluginId: null },
        {
          name: "sentry",
          runtimeStatus: "failed",
          toolsError: "tools/list timed out",
          pluginId: "sentry@openai",
        },
        {
          name: "linear",
          runtimeStatus: "authenticationRequired",
          toolsError: null,
          pluginId: null,
          authStatus: "notLoggedIn",
        },
        { name: "slow", runtimeStatus: null, toolsError: null, pluginId: null },
      ],
      nextCursor: null,
    }),
    "mcpServer/oauth/login": (p) => {
      if (p.name === "gone") throw new Error("No MCP server named 'gone' found.");
      return { authorizationUrl: `https://idp.example/authorize?server=${p.name}` };
    },
    "config/mcpServer/reload": () => ({}),
    "config/read": (p) => ({
      config: options.config ?? {
        mcp_servers: {
          docs: { url: "https://docs.example/mcp", enabled: false },
          linear: { url: "https://linear.example/mcp", http_headers: { "X-Key": "sekrit-value" } },
          files: { command: "npx", args: ["-y", "fs"], env: { ROOT: "sekrit-value" } },
          team: { url: "https://team.example/mcp" },
        },
      },
      origins: {
        "mcp_servers.docs.url": { name: { type: "user", file: "/h/config.toml" }, version: "v" },
        "mcp_servers.team.url": {
          name: { type: "project", dotCodexFolder: "/repo/.codex" },
          version: "v",
        },
      },
      layers: p.includeLayers === true && options.layers !== null ? (options.layers ?? []) : null,
    }),
    "config/batchWrite": () => ({
      status: "ok",
      version: "v",
      filePath: "/home/.codex/config.toml",
    }),
  };
  const rpc: CodexRpc = {
    request: (method, params) =>
      method === "config/mcpServer/reload" && options.reload !== undefined
        ? options.reload.pipe(Effect.as({} as never))
        : Effect.try({
            try: () => {
              calls.push([method, params]);
              return (results[method] as (p: unknown) => unknown)(params) as never;
            },
            catch: (error) => new CodexRpcError({ method, message: (error as Error).message }),
          }),
    notify: () => Effect.void,
    respond: (id, result) =>
      (options.respond ?? Effect.void).pipe(
        Effect.andThen(Effect.sync(() => void responses.push([id, result]))),
      ),
    messages: Stream.empty,
  };
  const layer = CodexHostLayer({
    newId: options.newId ?? (() => "id-1"),
    ...(options.machineHolds === undefined ? {} : { machineHolds: options.machineHolds }),
  }).pipe(
    Layer.provide(
      Layer.merge(
        Layer.succeed(CodexServers)({
          acquire: (profileId, home) =>
            Effect.sync(() => {
              acquired.push(profileId ?? "local");
              homes.push(home);
              return {
                rpc,
                cliVersion:
                  options.cliVersion === null ? undefined : (options.cliVersion ?? "0.166.0"),
                openThread: (_resumeId, open) => open,
                waitForThreadExit: () => Effect.void,
                configCurrent: Effect.succeed(true),
                gateway: profileId !== undefined,
                warnings: ["version skew"],
                subscribe: (_threadId, next) => Effect.sync(() => void (listener = next)),
                retain: Effect.acquireRelease(
                  Effect.sync(() => {
                    holds.count++;
                    return true;
                  }),
                  () => Effect.sync(() => void holds.count--),
                ),
                generated: [],
              };
            }),
          opening: (home, gate) => (open) =>
            Effect.sync(() => void openings.push([home, gate])).pipe(Effect.andThen(open)),
          gateReady: options.gateReady ?? false,
          gateReadyFor: (home) =>
            home === "owned"
              ? options.nativeGateReady === true
              : home === "gateway" && options.gateReady === true,
          invalidate: () => Effect.void,
          retire: () => Effect.void,
          retireAll: Effect.sync(() => {
            retires.count++;
          }),
          running: Effect.succeed(
            (options.alsoRunning ?? []).map((home) => ({
              home,
              server: {
                rpc: {
                  ...rpc,
                  request: (method, params) =>
                    Effect.suspend(() => {
                      otherCalls.push([home, method, params]);
                      return options.othersFailWith === undefined
                        ? Effect.succeed({} as never)
                        : Effect.fail(
                            new CodexRpcError({ method, message: options.othersFailWith }),
                          );
                    }),
                },
                openThread: (_resumeId, open) => open,
                waitForThreadExit: () => Effect.void,
                configCurrent: Effect.succeed(true),
                gateway: home === "gateway",
                warnings: [],
                subscribe: () => Effect.void,
                retain: Effect.succeed(true),
                generated: [],
              },
            })),
          ),
          homes: options.homes ?? ["user"],
          history: (home) =>
            Effect.sync(() => {
              historyHomes.push(home);
              return {
                rpc,
                openThread: (_resumeId, open) => open,
                waitForThreadExit: () => Effect.void,
                configCurrent: Effect.succeed(true),
                gateway: false,
                warnings: [],
                subscribe: (_threadId, next) => Effect.sync(() => void (listener = next)),
                retain: Effect.succeed(true),
                generated: [],
              };
            }),
        }),
        Layer.succeed(GatewayKeyProvider)({
          credentials: (profileId, agent) =>
            profileId === profile.id
              ? Effect.succeed({ profile, key: Redacted.make("secret") })
              : Effect.fail(new AgentUnavailable({ agent, message: "no profile" })),
        }),
      ),
    ),
  );
  return {
    calls,
    otherCalls,
    responses,
    acquired,
    homes,
    historyHomes,
    openings,
    holds,
    retires,
    layer,
    push: (message: ServerNotification | ServerRequest) => listener?.message(message),
  };
};

export const project = (dotCodexFolder: string, disabledReason: string | null) => ({
  name: { type: "project", dotCodexFolder },
  version: "v",
  config: {},
  disabledReason,
});

export const openSession = (overrides: Partial<OpenSessionOptions> = {}) =>
  Effect.gen(function* () {
    const host = yield* CodexHost;
    return yield* host.open({ threadId: ThreadId.make("t1"), cwd: "/repo", ...overrides });
  });

export const take = (session: AgentSession, n: number) =>
  Stream.runCollect(Stream.take(session.events, n));

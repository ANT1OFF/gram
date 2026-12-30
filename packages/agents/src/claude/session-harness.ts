import type {
  CanUseTool,
  ModelInfo,
  McpServerStatus,
  Options,
  PermissionResult,
  Query,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { OperatorSignIn } from "./operator-sign-in.ts";
import type { AgentUnavailable } from "@gram/contracts";
import { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { GatewayKeyProvider, type GatewayKeyProviderShape } from "../gateway.ts";
import type { AgentSession, OpenSessionOptions } from "../host.ts";
import type { VersionNotice } from "./binary.ts";
import { ClaudeEnvironment } from "./environment.ts";
import { AsyncPushQueue } from "./input-queue.ts";
import { ClaudeSdk, type ClaudeSdkShape } from "./sdk.ts";
import { ClaudeHost, ClaudeHostLayer, type ClaudeHostConfig } from "./session.ts";

/** An SDK task lifecycle message, trimmed to what the session reads. */

/** The fake Agent SDK query and session harness `session.test.ts` drives the Claude adapter with. */
export class FakeQuery {
  readonly output = new AsyncPushQueue<SDKMessage>();
  readonly inputs: Array<SDKUserMessage> = [];
  readonly calls: Array<string> = [];
  closed = false;
  initFails = false;
  initError = "the CLI exited";
  /** The size `getContextUsage` says the CLI compacts at; it rejects without one. */
  compactWindow: number | undefined;
  /** What `mcpServerStatus` answers. */
  mcpStatuses: Array<McpServerStatus> = [];
  interruptResult: Promise<undefined> = Promise.resolve(undefined);
  /** Modes `setPermissionMode` rejects, as the CLI does for a mode the session can't enter. */
  refusedModes: ReadonlyArray<string> = [];

  readonly options: Options;

  constructor(options: Options, prompt: AsyncIterable<SDKUserMessage>) {
    this.options = options;
    void (async () => {
      for await (const message of prompt) this.inputs.push(message);
    })();
  }

  [Symbol.asyncIterator]() {
    return this.output[Symbol.asyncIterator]();
  }

  initializationResult() {
    if (this.initFails) return Promise.reject(new Error(this.initError));
    return Promise.resolve({
      commands: [{ name: "review", description: "Review a PR", argumentHint: "" }],
      agents: [],
      models: [],
      account: {},
    });
  }

  supportedModels() {
    this.calls.push("supportedModels");
    return Promise.resolve([
      {
        value: "default",
        displayName: "Default (recommended)",
        description: "Opus 5",
        supportsEffort: true,
        supportedEffortLevels: ["low", "high", "max"],
      },
      { value: "haiku", displayName: "Haiku", description: "" },
    ]);
  }

  /** Rejects for the task `gone`, as the SDK does for one that has already ended. */
  stopTask(taskId: string) {
    this.calls.push(`stopTask:${taskId}`);
    return taskId === "gone" ? Promise.reject(new Error("no such task")) : Promise.resolve();
  }

  mcpServerStatus() {
    return Promise.resolve(this.mcpStatuses);
  }

  getContextUsage() {
    return this.compactWindow === undefined
      ? Promise.reject(new Error("no context report"))
      : Promise.resolve({
          rawMaxTokens: this.compactWindow,
          autoCompactThreshold: this.compactWindow - 33_000,
        });
  }

  interrupt() {
    this.calls.push("interrupt");
    return this.interruptResult;
  }

  setPermissionMode(mode: string) {
    this.calls.push(`setPermissionMode:${mode}`);
    return this.refusedModes.includes(mode)
      ? Promise.reject(new Error(`Cannot set permission mode to ${mode}`))
      : Promise.resolve();
  }

  setModel(model?: string) {
    this.calls.push(`setModel:${model}`);
    return Promise.resolve();
  }

  applyFlagSettings(settings: Record<string, unknown>) {
    this.calls.push(`applyFlagSettings:${JSON.stringify(settings)}`);
    return Promise.resolve();
  }

  close() {
    this.closed = true;
    this.output.end();
  }

  canUseTool(...args: Parameters<CanUseTool>): Promise<PermissionResult> {
    const canUseTool = this.options.canUseTool;
    if (!canUseTool) throw new Error("no canUseTool");
    return canUseTool(...args) as Promise<PermissionResult>;
  }
}

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly handler: (args: unknown, extra: unknown) => Promise<unknown>;
  readonly extras?: { alwaysLoad?: boolean };
}

export interface HarnessOptions {
  readonly config?: ClaudeHostConfig;
  /** Added to the environment the session runs in. */
  readonly env?: Readonly<Record<string, string>>;
  readonly warnings?: ReadonlyArray<string>;
  readonly versionNotice?: VersionNotice;
  readonly auth?: Effect.Effect<void, AgentUnavailable>;
  /** The machine's operator chose Claude Code's own key auth. */
  readonly keyAuth?: boolean;
  /** The sign-in that operator gave the host at its start. */
  readonly operatorSignIn?: OperatorSignIn;
  /** Registers a gateway key provider, as the server does. */
  readonly gateway?: GatewayKeyProviderShape;
  /** The CLI writes this to stderr and exits during startup. */
  readonly startupStderr?: string;
  /** What the SDK's startup rejects with; with it, startup fails even without `startupStderr`. */
  readonly startupError?: string;
  /** The SDK's transcript reader; absent, the host reads no past sessions. */
  readonly sessionMessages?: NonNullable<ClaudeSdkShape["getSessionMessages"]>;
  /** The SDK's raw transcript reader; absent, the host reads no saved cost. */
  readonly transcript?: NonNullable<ClaudeSdkShape["importSessionToStore"]>;
  /** What `claude --version` reported; absent, it couldn't be read. */
  readonly cliVersion?: string;
  /** Stands in for each query's `supportedModels`, called with how many queries came before. */
  readonly supportedModels?: (index: number) => Promise<ReadonlyArray<ModelInfo>>;
  /** The query's `getTaskOutput`, which SDK 0.3.296 has but leaves out of `Query`; absent, none. */
  readonly usage?: () => Promise<unknown>;
  readonly taskOutput?: (taskId: string) => Promise<unknown>;
}

export const harness = (options: HarnessOptions = {}) => {
  const queries: Array<FakeQuery> = [];
  const tools: Array<ToolDefinition> = [];
  let ids = 0;
  const sdk: ClaudeSdkShape = {
    query: ((params: { prompt: AsyncIterable<SDKUserMessage>; options?: Options }) => {
      const q = new FakeQuery(params.options ?? {}, params.prompt);
      const supported = options.supportedModels;
      if (supported !== undefined) {
        const index = queries.length;
        q.supportedModels = () => {
          q.calls.push("supportedModels");
          return supported(index) as ReturnType<FakeQuery["supportedModels"]>;
        };
      }
      if (options.usage !== undefined) {
        Object.assign(q, {
          usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: (opts: unknown) => {
            q.calls.push(`get_usage:${JSON.stringify(opts)}`);
            return options.usage!();
          },
        });
      }
      const taskOutput = options.taskOutput;
      if (taskOutput !== undefined) {
        Object.assign(q, {
          getTaskOutput: (taskId: string) => {
            q.calls.push(`getTaskOutput:${taskId}`);
            return taskOutput(taskId);
          },
        });
      }
      if (options.startupStderr !== undefined) {
        q.options.stderr?.(options.startupStderr);
        q.initFails = true;
      }
      if (options.startupError !== undefined) {
        q.initError = options.startupError;
        q.initFails = true;
      }
      queries.push(q);
      return q as unknown as Query;
    }) as ClaudeSdkShape["query"],
    tool: ((
      name: string,
      description: string,
      inputSchema: Record<string, unknown>,
      handler: ToolDefinition["handler"],
      extras?: ToolDefinition["extras"],
    ) => {
      const definition = { name, description, inputSchema, handler, ...(extras ? { extras } : {}) };
      tools.push(definition);
      return definition;
    }) as unknown as ClaudeSdkShape["tool"],
    createSdkMcpServer: ((o: { name: string }) => ({
      type: "sdk",
      name: o.name,
      instance: {},
    })) as unknown as ClaudeSdkShape["createSdkMcpServer"],
    version: "0.3.273",
    ...(options.sessionMessages === undefined
      ? {}
      : { getSessionMessages: options.sessionMessages }),
    ...(options.transcript === undefined ? {} : { importSessionToStore: options.transcript }),
  };
  const authChecks = { count: 0 };
  const layer = ClaudeHostLayer({ newId: () => `id-${++ids}`, ...options.config }).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ClaudeSdk)(sdk),
        Layer.succeed(ClaudeEnvironment)({
          invalidate: Effect.void,
          prepare: Effect.succeed({
            binaryPath: "/bin/claude",
            sdkExecutable: "/bin/claude",
            env: { PATH: "/bin", CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1", ...options.env },
            warnings: options.warnings ?? [],
            ...(options.versionNotice === undefined
              ? {}
              : { versionNotice: options.versionNotice }),
            ...(options.cliVersion === undefined ? {} : { cliVersion: options.cliVersion }),
          }),
          checkAuth: () =>
            Effect.suspend(() => {
              authChecks.count += 1;
              return options.auth ?? Effect.void;
            }),
          ...(options.keyAuth === undefined ? {} : { keyAuth: options.keyAuth }),
          ...(options.operatorSignIn === undefined
            ? {}
            : { operatorSignIn: options.operatorSignIn }),
        }),
        ...(options.gateway === undefined
          ? []
          : [Layer.succeed(GatewayKeyProvider)(options.gateway)]),
      ),
    ),
  );
  return { queries, tools, layer, authChecks };
};

export const openSession = (overrides: Partial<OpenSessionOptions> = {}) =>
  Effect.gen(function* () {
    const host = yield* ClaudeHost;
    return yield* host.open({ threadId: ThreadId.make("t1"), cwd: "/repo", ...overrides });
  });

export const take = (session: AgentSession, n: number) =>
  Stream.runCollect(Stream.take(session.events, n));

/** Lets pending promise callbacks and the fake's input loop run. */
export const settle = Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)));
/** Enough turns of the event loop for the pump to read every message pushed so far. */
export const drain = Effect.forEach(Array.from({ length: 10 }), () => settle, { discard: true });

export const query = (h: ReturnType<typeof harness>): FakeQuery => {
  const q = h.queries[0];
  if (!q) throw new Error("query not opened");
  return q;
};

export const signal = (): AbortController["signal"] => new AbortController().signal;

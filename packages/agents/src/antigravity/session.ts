import {
  AgentUnavailable,
  batchFileInvocation,
  isWindowsBatchFile,
  type AgentCapabilities,
  type AgentModel,
  type ReasoningVariant,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";

import type { AgentHost } from "../host.ts";
import {
  baseMessageOf,
  SIGN_IN_PATTERN,
  type AcpAgentSpec,
  type AcpHostConfig,
} from "../acp/agent.ts";
import { commandsOf } from "../acp/content.ts";
import type { AcpConnection } from "../acp/connection.ts";
import { makeAcpHost, withAcpAgent } from "../acp/host.ts";
import { record, text } from "../acp/json.ts";
import { makeAcpMapper } from "../acp/mapper.ts";
import {
  antigravityMode,
  antigravityModels,
  antigravityToolName,
  autoAnswer,
  configFolderName,
  configOption,
  outputText,
  promptUsage,
  toolFor,
} from "./extensions.ts";
import {
  antigravitySubscriptionLimits,
  antigravityUsageEnv,
  isAntigravitySignedOut,
  isAntigravityUsageUnsupported,
} from "./limits.ts";
import { refuseCustomizations } from "./workspace.ts";

export const ANTIGRAVITY_CAPABILITIES: AgentCapabilities = {
  fork: false,
  rewind: "none",
  steer: false,
  steerInterrupt: true,
  planMode: true,
  approvalScopes: ["once"],
  userQuestions: true,
  costReporting: false,
  perTurnModel: true,
  reasoningEffort: true,
  listSessions: true,
  subagentStreams: false,
  stopTasks: false,
};

/** The arguments every Antigravity agent starts with: its ACP server over stdio. */
export const ANTIGRAVITY_AGENT_ARGS = ["acp"] as const;

/** The arguments used to read Antigravity's subscription quota without starting a session. */
export const ANTIGRAVITY_USAGE_ARGS = ["usage", "--json"] as const;

const USAGE_TIMEOUT_MS = 30_000;
const USAGE_MAX_BUFFER = 512 * 1024;
const USAGE_UNSUPPORTED_MESSAGE =
  "Update Antigravity to 1.5.22 or newer to read subscription limits.";

export interface AntigravityUsageOutput {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
}

export type RunAntigravityUsage = (
  binary: string,
  args: ReadonlyArray<string>,
  env: Record<string, string>,
) => Effect.Effect<AntigravityUsageOutput, AgentUnavailable>;

const runAgyUsage: RunAntigravityUsage = (binary, args, env) => {
  const batch = process.platform === "win32" && isWindowsBatchFile(binary);
  const invocation = batch ? batchFileInvocation(binary, args) : { file: binary, args };
  return Effect.callback<AntigravityUsageOutput, AgentUnavailable>((resume, signal) => {
    execFile(
      invocation.file,
      [...invocation.args],
      {
        env,
        ...(batch ? { shell: true } : {}),
        signal,
        windowsHide: true,
        encoding: "utf8",
        maxBuffer: USAGE_MAX_BUFFER,
      },
      (error, stdout, stderr) => {
        if (error === null) return resume(Effect.succeed({ stdout, stderr, exitCode: 0 }));
        if (typeof error.code === "number")
          return resume(Effect.succeed({ stdout, stderr, exitCode: error.code }));
        if (error.signal) return resume(Effect.succeed({ stdout, stderr, exitCode: null }));
        resume(
          Effect.fail(
            new AgentUnavailable({
              agent: "antigravity",
              reason: "startup-failed",
              message: `Antigravity could not read subscription limits: ${error.message}`,
            }),
          ),
        );
      },
    );
  }).pipe(
    Effect.timeoutOrElse({
      duration: USAGE_TIMEOUT_MS,
      orElse: () =>
        Effect.fail(
          new AgentUnavailable({
            agent: "antigravity",
            reason: "startup-failed",
            message: "Antigravity subscription limit query timed out.",
          }),
        ),
    }),
  );
};

/** What a failed start or session says when the CLI has no usable sign-in. */
export const SIGN_IN_MESSAGE =
  "Not signed in. Run `agy` in a terminal and sign in, then start the thread again.";

const SIGNED_OUT = new RegExp(`${SIGN_IN_PATTERN.source}|logged in`, "i");

const SIGNED_METHODS: ReadonlySet<string> = new Set([
  "session/new",
  "session/load",
  "session/resume",
  "session/list",
]);

/** What the thread says when it falls back on the Gemini API key. */
export const API_KEY_NOTICE =
  "Signed out of Google: this thread runs on your GEMINI_API_KEY and is billed to it.";

/**
 * `connection` signing in headless on the Gemini API key its environment holds (`GEMINI_API_KEY`),
 * as a sandbox's does, but only once a request that needs a sign-in has failed for want of one:
 * on a desktop the CLI's own keyring sign-in comes first, and a key the person keeps for other tools
 * never takes its place. When the key does, `notice` says so (`API_KEY_NOTICE`).
 */
export const withHeadlessSignIn = (
  connection: AcpConnection,
  env: Readonly<Record<string, string | undefined>>,
  notice: (message: string) => void = () => {},
): AcpConnection => {
  const key = env["GEMINI_API_KEY"];
  if (key === undefined || key.trim() === "") return connection;
  let signedIn = false;
  return {
    ...connection,
    request: async (method: string, params: Record<string, unknown>) => {
      try {
        return await connection.request(method, params);
      } catch (error) {
        if (signedIn || !SIGNED_METHODS.has(method) || !SIGNED_OUT.test(baseMessageOf(error)))
          throw error;
        await connection.request("authenticate", { methodId: "gemini-api-key" });
        signedIn = true;
        notice(API_KEY_NOTICE);
        return connection.request(method, params);
      }
    },
  };
};

const ANTIGRAVITY: AcpAgentSpec = {
  kind: "antigravity",
  name: "Antigravity",
  capabilities: ANTIGRAVITY_CAPABILITIES,
  args: ANTIGRAVITY_AGENT_ARGS,
  signInMessage: SIGN_IN_MESSAGE,
  signInPattern: SIGNED_OUT,
  signIn: withHeadlessSignIn,
  refuses: refuseCustomizations,
  updateMethods: ["session/update"],
  commandsOf,
  appToolsServer: () => `gram${randomBytes(4).toString("hex")}`,
  mapper: (sessionId, newMessageId, server, log) =>
    makeAcpMapper({
      agent: "antigravity",
      agentName: "Antigravity",
      sessionId,
      newMessageId,
      toolOf: (update) => toolFor(antigravityToolName(update), record(update["rawInput"]), server),
      outputOf: outputText,
      refusal: "Antigravity declined to continue.",
      extension: (update, turn) => {
        if (update["sessionUpdate"] !== "usage_update") return false;
        const used = update["used"];
        const size = update["size"];
        if (typeof used === "number") turn.setContextTokens(used);
        if (typeof size === "number") turn.setContextWindow(size);
        return true;
      },
      promptUsage,
      log,
    }),
  autoAnswer,
  modeIdFor: antigravityMode,
  sessionParams: (options) => {
    const extra = options.additionalDirectories ?? [];
    return extra.length === 0 ? {} : { additionalDirectories: extra };
  },
  instructionsMeta: (instructions) => ({
    _meta: { antigravity: { systemPrompt: { append: instructions } } },
  }),
  transcriptToolName: (update) => toolFor(antigravityToolName(update), {}, "").name,
  loadAnswersAnyId: true,
  setUp: ({ connection, sessionId: id, opened, options, mode, gate, mapper, call }) =>
    Effect.gen(function* () {
      const models = antigravityModels(opened);
      yield* call("Antigravity didn't take Gram's mode", "session/set_mode", {
        sessionId: id,
        modeId: antigravityMode(mode, gate),
      });

      let model = text(configOption(opened, "model")["currentValue"]) ?? "";
      const applyModel = (wanted: string | undefined, effort: ReasoningVariant | undefined) =>
        Effect.gen(function* () {
          if (wanted !== undefined && wanted !== "" && wanted !== "default" && wanted !== model) {
            yield* call("Antigravity didn't change model", "session/set_config_option", {
              sessionId: id,
              configId: "model",
              value: wanted,
            });
            model = wanted;
          }
          mapper.setModel(model);
          const efforts = models.find((each) => each.id === model)?.efforts ?? [];
          if (effort !== undefined && efforts.includes(effort))
            yield* call("Antigravity didn't change thinking level", "session/set_config_option", {
              sessionId: id,
              configId: "thought_level",
              value: effort,
            });
        });
      yield* applyModel(options.model?.model, options.model?.variant);
      return {
        model,
        setMode: async (next) => {
          await connection.request("session/set_mode", {
            sessionId: id,
            modeId: antigravityMode(next, gate),
          });
        },
        setModel: (next) => applyModel(next.model, next.variant),
      };
    }),
};

const listedModels = async (connection: AcpConnection): Promise<ReadonlyArray<AgentModel>> => {
  const opened = record(
    await connection.request("session/new", { cwd: homedir(), mcpServers: [] }),
  );
  const id = text(opened["sessionId"]);
  if (id !== undefined)
    await connection.request("session/close", { sessionId: id }).catch(() => {});
  return antigravityModels(opened);
};

/**
 * The Antigravity host: one `agy acp` per session, on the user's own sign-in (or the Gemini API
 * key of a sandbox), driven over the Agent Client Protocol. Antigravity keeps the session; Gram
 * resumes it by id.
 */
export const makeAntigravityHost = (
  given: AcpHostConfig & {
    /**
     * Antigravity's config folder of Gram's own, which every agent process starts on
     * (`--gemini-dir`, in place of `args`). A change in the folder Gram keeps it in always shows
     * its card rather than going through in Bypass or Auto.
     */
    readonly geminiDir?: string;
    /**
     * Login-shell environment for `agy usage --json` (which does not use `--gemini-dir` and should
     * not create or reset Gram's owned config folder on a background poll). Defaults to `env`.
     */
    readonly usageEnv?: Effect.Effect<
      Readonly<Record<string, string | undefined>>,
      AgentUnavailable
    >;
    /** Runs `agy usage --json`; tests stand one in. */
    readonly runUsage?: RunAntigravityUsage;
  },
): Effect.Effect<AgentHost> => {
  const { geminiDir, usageEnv, runUsage = runAgyUsage, ...rest } = given;
  const config: AcpHostConfig =
    geminiDir === undefined ? rest : { ...rest, args: Effect.succeed(["--gemini-dir", geminiDir]) };
  const guarded = geminiDir === undefined ? [] : [configFolderName(geminiDir)];
  const spec: AcpAgentSpec = {
    ...ANTIGRAVITY,
    autoAnswer: (mode, gate, call, roots, server) =>
      autoAnswer(mode, gate, call, roots, server, guarded),
  };
  let signedOut = false;
  let usageUnsupported = false;
  const clearLatches = () => {
    signedOut = false;
    usageUnsupported = false;
  };
  const readSubscriptionLimits = Effect.gen(function* () {
    if (signedOut) {
      return yield* new AgentUnavailable({
        agent: "antigravity",
        reason: "not-logged-in",
        message: SIGN_IN_MESSAGE,
      });
    }
    if (usageUnsupported) {
      return yield* new AgentUnavailable({
        agent: "antigravity",
        reason: "startup-failed",
        message: USAGE_UNSUPPORTED_MESSAGE,
      });
    }
    const binary = yield* config.binary;
    const env = antigravityUsageEnv(yield* usageEnv ?? config.env);
    const output = yield* runUsage(binary, ANTIGRAVITY_USAGE_ARGS, env);
    if (output.exitCode === 0) return antigravitySubscriptionLimits(output.stdout);
    const combined = `${output.stderr}\n${output.stdout}`;
    if (isAntigravitySignedOut(combined)) {
      signedOut = true;
      return yield* new AgentUnavailable({
        agent: "antigravity",
        reason: "not-logged-in",
        message: SIGN_IN_MESSAGE,
      });
    }
    if (isAntigravityUsageUnsupported(combined)) {
      usageUnsupported = true;
      return yield* new AgentUnavailable({
        agent: "antigravity",
        reason: "startup-failed",
        message: USAGE_UNSUPPORTED_MESSAGE,
      });
    }
    return yield* new AgentUnavailable({
      agent: "antigravity",
      reason: "startup-failed",
      message: "Antigravity could not read subscription limits.",
    });
  });
  const base = makeAcpHost(config, spec, {
    listModels: withAcpAgent(
      config,
      spec,
      homedir(),
      "Couldn't list Antigravity's models",
      listedModels,
    ),
    readSubscriptionLimits,
  });
  return Effect.succeed({
    ...base,
    open: (options) => base.open(options).pipe(Effect.tap(() => Effect.sync(clearLatches))),
    listModels: (options) =>
      base.listModels(options).pipe(Effect.tap(() => Effect.sync(clearLatches))),
    reloadConfig: (profileId) =>
      Effect.sync(clearLatches).pipe(Effect.andThen(base.reloadConfig?.(profileId) ?? Effect.void)),
  });
};

import {
  AgentUnavailable,
  currentAntigravityModel,
  type ModelRef,
  type AgentCapabilities,
  type AgentModel,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { randomBytes } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";

import type { AgentHost } from "../host.ts";
import { runCommand } from "../cli/process.ts";
import {
  baseMessageOf,
  SIGN_IN_PATTERN,
  type AcpAgentSpec,
  type AcpHostConfig,
} from "../acp/agent.ts";
import { commandsOf } from "../acp/content.ts";
import type { AcpConnection } from "../acp/connection.ts";
import { makeAcpHost, withAcpAgent } from "../acp/host.ts";
import { type Json, record, text } from "../acp/json.ts";
import { makeAcpMapper } from "../acp/mapper.ts";
import type { Tampering } from "../acp/watch.ts";
import {
  antigravityCurrentModel,
  antigravityMode,
  antigravityModels,
  antigravityToolName,
  autoAnswer,
  configFolderName,
  outputText,
  promptUsage,
  toolFor,
} from "./extensions.ts";
import {
  antigravityUsageEnv,
  isAntigravitySignedOut,
  asksBeforeEveryCall,
  isAntigravityUsageUnsupported,
  parseAntigravityUsageOutput,
  parseAntigravityVersion,
  supportsAntigravitySteering,
  supportsAntigravityUsage,
} from "./limits.ts";
import { changedConfig } from "./own-config.ts";
import { withPlanStart } from "./plan-start.ts";
import { refuseCustomizations } from "./workspace.ts";

export const ANTIGRAVITY_CAPABILITIES: AgentCapabilities = {
  fork: true,
  rewind: "none",
  steer: true,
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

/** The arguments used to verify `agy` supports `usage --json` before invoking it. */
export const ANTIGRAVITY_VERSION_ARGS = ["--version"] as const;

/** The arguments used to read Antigravity's subscription quota without starting a session. */
export const ANTIGRAVITY_USAGE_ARGS = ["usage", "--json"] as const;

const USAGE_TIMEOUT_MS = 30_000;
const VERSION_TIMEOUT_MS = 10_000;
const USAGE_MAX_BUFFER = 512 * 1024;
const USAGE_KILL_GRACE_MS = 1_000;
const USAGE_UNSUPPORTED_MESSAGE =
  "Update Antigravity to 1.5.22 or newer to read subscription limits.";
const unsupportedError = () =>
  new AgentUnavailable({
    agent: "antigravity",
    reason: "startup-failed",
    message: USAGE_UNSUPPORTED_MESSAGE,
  });

const statBinaryIdentity = (binary: string): Effect.Effect<string | undefined> =>
  Effect.tryPromise(async () => {
    const resolved = await realpath(binary);
    const info = await stat(resolved);
    return `${resolved}:${info.dev}:${info.ino}:${info.size}:${Math.trunc(info.mtimeMs)}`;
  }).pipe(Effect.orElseSucceed(() => undefined));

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

const runAgyUsage: RunAntigravityUsage = (binary, args, env) =>
  runCommand(binary, args, {
    env,
    timeoutMs: args[0] === "--version" ? VERSION_TIMEOUT_MS : USAGE_TIMEOUT_MS,
    isolateSession: true,
    captureStderr: true,
    maxBytes: USAGE_MAX_BUFFER,
    killGraceMs: USAGE_KILL_GRACE_MS,
  }).pipe(
    Effect.map((output) => ({
      stdout: output.stdout,
      stderr: output.stderr ?? "",
      exitCode: output.exitCode,
    })),
    Effect.mapError(
      (error) =>
        new AgentUnavailable({
          agent: "antigravity",
          reason: "startup-failed",
          message: `Antigravity could not read subscription limits: ${error.message}`,
        }),
    ),
  );

/** What a failed start or session says when the CLI has no usable sign-in. */
export const SIGN_IN_MESSAGE =
  process.platform === "linux"
    ? "Not signed in. Run `agy` as the user running Gram on this machine. If you're already signed in, check that Gram uses the same home directory and can access your unlocked keyring if you use one. Then start the thread again."
    : "Not signed in. Run `agy` in a terminal and sign in, then start the thread again.";

const SIGNED_OUT = new RegExp(`${SIGN_IN_PATTERN.source}|logged in`, "i");

const SIGNED_METHODS: ReadonlySet<string> = new Set([
  "session/new",
  "session/fork",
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
    request: async (method, params, onReply) => {
      const signsIn = (error: unknown) =>
        !signedIn && SIGNED_METHODS.has(method) && SIGNED_OUT.test(baseMessageOf(error));
      let retriesAfterSignIn: boolean | undefined;
      try {
        return await connection.request(method, params, (reply) => {
          retriesAfterSignIn = !reply.ok && signsIn(reply.error);
          if (!retriesAfterSignIn) onReply?.(reply);
        });
      } catch (error) {
        if (!(retriesAfterSignIn ?? signsIn(error))) throw error;
        await connection.request("authenticate", { methodId: "gemini-api-key" });
        signedIn = true;
        notice(API_KEY_NOTICE);
        return connection.request(method, params, onReply);
      }
    },
  };
};

/**
 * Whether an `initialize` response from `agy acp` shows mid-turn prompt-handover steering support:
 * either an explicit steering capability (`sessionCapabilities.steering` or
 * `_meta.antigravity.steering`) or `agentInfo.version >= 1.5.0`.
 */
export const antigravitySteerSupported = (initialized: Json): boolean => {
  const capabilities = record(initialized["agentCapabilities"]);
  const sessionCaps = record(capabilities["sessionCapabilities"]);
  const meta = record(record(capabilities["_meta"])["antigravity"]);
  if (Predicate.isObject(sessionCaps["steering"]) || meta["steering"] === true) return true;
  const version = text(record(initialized["agentInfo"])["version"]);
  return version !== undefined && supportsAntigravitySteering(version);
};

const GATE_VERSION_MESSAGE =
  "Update Antigravity to 1.6.0 or newer: an older one can act through a connector without asking, and this thread asks before actions leave the machine.";

const holdsOutwardGate = (initialized: Json): boolean => {
  const version = text(record(initialized["agentInfo"])["version"]);
  return version !== undefined && asksBeforeEveryCall(version);
};

const planted = (roots: ReadonlyArray<string>): Tampering | undefined => {
  const problem = refuseCustomizations(roots);
  return problem === undefined ? undefined : { problem, mayPass: false };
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
  tampered: planted,
  updateMethods: ["session/update"],
  commandsOf,
  appToolsServer: () => `gram${randomBytes(4).toString("hex")}`,
  mapper: (sessionId, newMessageId, server, log) =>
    makeAcpMapper({
      agent: "antigravity",
      agentName: "Antigravity",
      possibleFailureText: (value) => /^\s*(?:⚠|$)/u.test(value),
      terminalFailureText: (value) =>
        /^\s*⚠️?[ \t]*(?:5-hour|weekly) third-party usage limit reached\. Switch to Gemini models or wait for your limit to reset\.(?: Resets in (?:\d+[dhms])+\.)?\s*$/iu.test(
          value,
        ) ||
        /^\s*⚠️?[ \t]*(?:(?:individual |weekly )?quota (?:reached|exceeded|exhausted)|usage limit reached)\.?[ \t]*(?:Please upgrade your subscription to increase your limits\.[ \t]*)?(?:Resets? (?:in (?:\d+[dhms])+|at (?:[01]?\d|2[0-3]):[0-5]\d(?: ?[ap]m)?)\.?)?\s*$/iu.test(
          value,
        ),
      promptFailure: (error) => {
        if (/\b(?:quota (?:reached|exhausted|exceeded)|usage limit reached)\b/i.test(error))
          return { kind: "rateLimit", retryable: false };
        if (
          /\b(?:HTTP 429|RESOURCE_EXHAUSTED \(code 429|rate limit exceeded|too many requests)\b/i.test(
            error,
          )
        )
          return { kind: "rateLimit", retryable: true };
        return undefined;
      },
      sessionId,
      newMessageId,
      toolOf: (update) => toolFor(antigravityToolName(update), record(update["rawInput"]), server),
      outputOf: outputText,
      refusal: "Antigravity declined to continue.",
      namesReplies: true,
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
  autoAnswer: (mode, gate, call, roots, server) => autoAnswer(mode, gate, call, roots, server),
  modeIdFor: antigravityMode,
  sessionParams: (options) => {
    const extra = options.additionalDirectories ?? [];
    return extra.length === 0 ? {} : { additionalDirectories: extra };
  },
  instructionsMeta: (instructions) => ({
    _meta: { antigravity: { systemPrompt: { append: instructions } } },
  }),
  transcriptToolName: (update) =>
    toolFor(antigravityToolName(update), record(update["rawInput"]), "").name,
  loadAnswersAnyId: true,
  setUp: ({ connection, sessionId: id, initialized, opened, options, mode, gate, mapper, call }) =>
    Effect.gen(function* () {
      if (gate !== undefined && !holdsOutwardGate(initialized))
        return yield* new AgentUnavailable({ agent: "antigravity", message: GATE_VERSION_MESSAGE });
      const models = antigravityModels(opened);
      yield* call("Antigravity didn't take Gram's mode", "session/set_mode", {
        sessionId: id,
        modeId: antigravityMode(mode, gate, opened),
      });

      let model = antigravityCurrentModel(opened, models);
      const applyModel = (ref: ModelRef | undefined) =>
        Effect.gen(function* () {
          const { model: wanted, variant: effort } =
            ref === undefined ? {} : currentAntigravityModel(ref);
          if (wanted !== undefined && wanted !== "" && wanted !== "default" && wanted !== model) {
            yield* call("Antigravity didn't change model", "session/set_config_option", {
              sessionId: id,
              configId: "model",
              value: wanted,
            });
            model = wanted;
          }
          if (model !== "") mapper.setModel(model);
          const efforts = models.find((each) => each.id === model)?.efforts ?? [];
          if (effort !== undefined && efforts.includes(effort))
            yield* call("Antigravity didn't change thinking level", "session/set_config_option", {
              sessionId: id,
              configId: "thought_level",
              value: effort,
            });
        });
      yield* applyModel(options.model);
      return {
        get model() {
          return model;
        },
        setMode: async (next) => {
          await connection.request("session/set_mode", {
            sessionId: id,
            modeId: antigravityMode(next, gate, opened),
          });
        },
        setModel: applyModel,
        steerByPrompt: antigravitySteerSupported(initialized),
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
     * (`--gemini-dir`, in place of `args`). A change in the folder Gram keeps it in shows its
     * card outside Bypass, and one that could change what Antigravity asks about stops the session
     * (`changedConfig`).
     */
    readonly geminiDir?: string;
    /** The file the machine says in how the person's Google plan stands (`withPlanStart`). */
    readonly startingFile?: string | undefined;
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
    /** Returns a fingerprint for the resolved binary file; tests may stand one in. */
    readonly binaryIdentity?: (binary: string) => Effect.Effect<string | undefined>;
  },
): Effect.Effect<AgentHost> => {
  const {
    geminiDir,
    startingFile,
    usageEnv,
    runUsage = runAgyUsage,
    binaryIdentity = statBinaryIdentity,
    ...rest
  } = given;
  const config: AcpHostConfig =
    geminiDir === undefined ? rest : { ...rest, args: Effect.succeed(["--gemini-dir", geminiDir]) };
  const guarded = geminiDir === undefined ? [] : [configFolderName(geminiDir)];
  const spec: AcpAgentSpec = {
    ...ANTIGRAVITY,
    signIn: (connection, env, notice, waiting) =>
      withPlanStart(withHeadlessSignIn(connection, env, notice), startingFile, waiting),
    autoAnswer: (mode, gate, call, roots, server) =>
      autoAnswer(mode, gate, call, roots, server, guarded),
    tampered: (roots) =>
      planted(roots) ?? (geminiDir === undefined ? undefined : changedConfig(geminiDir)),
  };
  let signedOut = false;
  let usageCapableKey: string | undefined;
  let usageUnsupportedKey: string | undefined;
  const clearSignedOut = () => {
    signedOut = false;
  };
  const clearAllLatches = () => {
    signedOut = false;
    usageCapableKey = undefined;
    usageUnsupportedKey = undefined;
  };
  const readSubscriptionLimits = Effect.gen(function* () {
    if (signedOut) {
      return yield* new AgentUnavailable({
        agent: "antigravity",
        reason: "not-logged-in",
        message: SIGN_IN_MESSAGE,
      });
    }
    const binary = yield* config.binary;
    const identity = yield* binaryIdentity(binary);
    const identityKey = identity === undefined ? undefined : `${binary}\0${identity}`;
    if (identityKey !== undefined && usageUnsupportedKey === identityKey) {
      return yield* unsupportedError();
    }
    const env = antigravityUsageEnv(yield* usageEnv ?? config.env);
    if (identityKey === undefined || usageCapableKey !== identityKey) {
      const version = yield* runUsage(binary, ANTIGRAVITY_VERSION_ARGS, env);
      const versionText = `${version.stdout}\n${version.stderr}`;
      if (version.exitCode === 0) {
        if (!supportsAntigravityUsage(versionText)) {
          usageUnsupportedKey = identityKey;
          usageCapableKey = undefined;
          return yield* unsupportedError();
        }
        usageCapableKey = identityKey;
        usageUnsupportedKey = undefined;
      } else {
        if (
          (parseAntigravityVersion(versionText) !== undefined &&
            !supportsAntigravityUsage(versionText)) ||
          isAntigravityUsageUnsupported(versionText)
        ) {
          usageUnsupportedKey = identityKey;
          usageCapableKey = undefined;
          return yield* unsupportedError();
        }
        return yield* new AgentUnavailable({
          agent: "antigravity",
          reason: "startup-failed",
          message: "Antigravity could not verify CLI version before reading subscription limits.",
        });
      }
    }
    const output = yield* runUsage(binary, ANTIGRAVITY_USAGE_ARGS, env);
    if (output.exitCode === 0) {
      const parsed = parseAntigravityUsageOutput(output.stdout, true);
      if (parsed.ok) return parsed.reports;
      if (parsed.reason === "signed-out") {
        signedOut = true;
        return yield* new AgentUnavailable({
          agent: "antigravity",
          reason: "not-logged-in",
          message: SIGN_IN_MESSAGE,
        });
      }
      if (parsed.reason === "unsupported" || parsed.reason === "billed-turn") {
        usageUnsupportedKey = identityKey;
        usageCapableKey = undefined;
        return yield* unsupportedError();
      }
      return yield* new AgentUnavailable({
        agent: "antigravity",
        reason: "startup-failed",
        message: `Antigravity returned invalid subscription limit output: ${parsed.detail}`,
      });
    }
    const parsedError = parseAntigravityUsageOutput(output.stdout, true);
    const combined = `${output.stderr}\n${output.stdout}`;
    if (
      (!parsedError.ok && parsedError.reason === "signed-out") ||
      isAntigravitySignedOut(combined)
    ) {
      signedOut = true;
      return yield* new AgentUnavailable({
        agent: "antigravity",
        reason: "not-logged-in",
        message: SIGN_IN_MESSAGE,
      });
    }
    if (
      (!parsedError.ok &&
        (parsedError.reason === "unsupported" || parsedError.reason === "billed-turn")) ||
      isAntigravityUsageUnsupported(combined)
    ) {
      usageUnsupportedKey = identityKey;
      usageCapableKey = undefined;
      return yield* unsupportedError();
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
    open: (options) => base.open(options).pipe(Effect.tap(() => Effect.sync(clearSignedOut))),
    listModels: (options) =>
      base.listModels(options).pipe(Effect.tap(() => Effect.sync(clearSignedOut))),
    reloadConfig: (profileId) =>
      Effect.sync(clearAllLatches).pipe(
        Effect.andThen(base.reloadConfig?.(profileId) ?? Effect.void),
      ),
  });
};

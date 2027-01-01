import {
  AgentUnavailable,
  GATEWAY_PROVIDER_ID,
  NotFound,
  gatewayAgentModel,
  gatewayModelForAgent,
  gatewayModelUsable,
  type AgentCapabilities,
  type AgentModel,
  type GatewayModel,
  type MessageId,
  type ProfileId,
  type ReasoningVariant,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as Redacted from "effect/Redacted";
import { homedir } from "node:os";

import type { GatewayCredentials } from "../gateway.ts";
import type { AgentHost } from "../host.ts";
import { withMcp, type OpenCodeMcp } from "./mcp.ts";
import { openOpenCode, real, serverKey } from "./open.ts";
import type { OpenCodeModel } from "./protocol.ts";
import type { OpenCodeServer, StartOpenCodeServer } from "./server.ts";

export const OPENCODE_CAPABILITIES: AgentCapabilities = {
  fork: true,
  rewind: "history",
  steer: true,
  steerInterrupt: true,
  planMode: true,
  approvalScopes: ["once", "session", "always"],
  userQuestions: true,
  costReporting: true,
  perTurnModel: true,
  reasoningEffort: true,
  listSessions: true,
  subagentStreams: false,
  stopTasks: true,
};

/** The env var a gateway profile's key reaches OpenCode by; the config names it, never the key. */
export const GATEWAY_KEY_ENV = "GRAM_OPENCODE_GATEWAY_KEY";

const unavailable = (message: string) => new AgentUnavailable({ agent: "opencode", message });

const attempt = <A>(what: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (error) =>
      unavailable(`${what}: ${error instanceof Error ? error.message : String(error)}`),
  });

/** Anthropic's models stay with Claude Code: OpenCode is offered every other maker's. */
export const isAnthropic = (model: Pick<OpenCodeModel, "id" | "providerID">): boolean =>
  model.providerID === "anthropic" ||
  /(^|[/.])(anthropic|claude)/i.test(model.id) ||
  model.id.toLowerCase().startsWith("claude");

const EFFORTS: ReadonlySet<string> = new Set(["none", "low", "medium", "high", "xhigh", "max"]);

/** What OpenCode lists that an agent can work with, as the pickers show it. */
export const agentModels = (models: ReadonlyArray<OpenCodeModel>): ReadonlyArray<AgentModel> =>
  models
    .filter(
      (model) =>
        model.capabilities?.tools !== false &&
        model.enabled !== false &&
        model.status !== "deprecated" &&
        !isAnthropic(model),
    )
    .map((model) => {
      const efforts = (model.variants ?? [])
        .map((variant) => variant.id)
        .filter((id): id is ReasoningVariant => EFFORTS.has(id));
      return {
        id: `${model.providerID}/${model.id}`,
        displayName: model.name,
        supportsEffort: efforts.length > 0,
        ...(efforts.length > 0 ? { efforts } : {}),
      };
    });

const variantsInPicker = (model: GatewayModel) => {
  const { efforts = [] } = gatewayAgentModel(model, "opencode");
  return efforts.length === 0
    ? {}
    : { capabilities: { reasoning: { supported: true, effort: efforts } } };
};

/**
 * OpenCode's config for a gateway profile: one OpenAI-compatible provider named like Codex's
 * (`gram`), on the profile's URL, with the key read from `GATEWAY_KEY_ENV`, and only the models
 * OpenCode is offered there.
 */
export const gatewayConfig = (credentials: GatewayCredentials): string => {
  const { profile } = credentials;
  const models = profile.models.filter(
    (model) => gatewayModelUsable(model) && gatewayModelForAgent(profile, model, "opencode"),
  );
  return JSON.stringify({
    ...(models[0] === undefined ? {} : { model: `${GATEWAY_PROVIDER_ID}/${models[0].id}` }),
    providers: {
      [GATEWAY_PROVIDER_ID]: {
        name: profile.name,
        env: [GATEWAY_KEY_ENV],
        package: "@opencode/ai/providers/openai-compatible",
        settings: { baseURL: profile.baseURL },
        models: Object.fromEntries(
          models.map((model) => [
            model.id,
            {
              name: model.name,
              ...variantsInPicker(model),
              ...(model.contextWindow === undefined
                ? {}
                : { limit: { context: model.contextWindow } }),
              ...(model.price === undefined
                ? {}
                : {
                    cost: {
                      input: model.price.input,
                      output: model.price.output,
                      ...(model.price.cachedInput === undefined
                        ? {}
                        : { cache: { read: model.price.cachedInput } }),
                    },
                  }),
            },
          ]),
        ),
      },
    },
  });
};

export interface OpenCodeHostConfig {
  /** The `opencode` executable; fails when it isn't installed. */
  readonly binary: Effect.Effect<string, AgentUnavailable>;
  /** The user's login-shell environment, which the server runs in. */
  readonly env: Effect.Effect<Readonly<Record<string, string | undefined>>>;
  /** A gateway profile and its key, for a thread on one. */
  readonly credentials: (
    profileId: ProfileId,
  ) => Effect.Effect<GatewayCredentials, AgentUnavailable>;
  /** Starts a server; tests stand one in. */
  readonly start: (input: StartOpenCodeServer) => Promise<OpenCodeServer>;
  readonly newMessageId: () => MessageId;
  /** This machine was started for threads' work alone, so what OpenCode saves on it is Gram's. */
  readonly machineHolds?: boolean;
}

const startFor = (
  config: OpenCodeHostConfig,
  profileId: ProfileId | undefined,
  tmpDir?: string,
  mcp?: OpenCodeMcp,
) =>
  Effect.gen(function* () {
    const binary = yield* config.binary;
    const base = yield* config.env;
    let env: Record<string, string | undefined> =
      tmpDir === undefined ? { ...base } : { ...base, TMPDIR: tmpDir };
    let inline: string | undefined;
    if (profileId !== undefined) {
      const credentials = yield* config.credentials(profileId);
      inline = gatewayConfig(credentials);
      env = { ...env, [GATEWAY_KEY_ENV]: Redacted.value(credentials.key) };
    }
    inline = withMcp(inline, mcp);
    if (inline !== undefined) env = { ...env, ...mcp?.env, OPENCODE_CONFIG_CONTENT: inline };
    return yield* Effect.tryPromise({
      try: () => config.start({ binary, env }),
      catch: (error) =>
        unavailable(
          `OpenCode didn't start: ${error instanceof Error ? error.message : String(error)}`,
        ),
    });
  });

/**
 * The OpenCode host: one `opencode serve` per gateway profile (and one on the user's own
 * configuration), started when first needed and stopped with the host, each session an OpenCode
 * session on it with its own event stream.
 */
export const makeOpenCodeHost = (
  config: OpenCodeHostConfig,
): Effect.Effect<AgentHost, never, Scope.Scope> =>
  Effect.gen(function* () {
    const servers = new Map<string, Promise<OpenCodeServer>>();
    const using = new Map<string, number>();
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        const all = [...servers.values()];
        servers.clear();
        await Promise.all(
          all.map((server) => server.then((running) => running.stop()).catch(() => undefined)),
        );
      }),
    );

    const serverFor = (
      profileId: ProfileId | undefined,
      tmpDir?: string,
      mcp?: OpenCodeMcp,
      owner: string | undefined = tmpDir,
    ) =>
      Effect.gen(function* () {
        const key = serverKey(profileId, owner, mcp);
        const existing = servers.get(key);
        if (existing !== undefined) {
          const running = yield* Effect.promise(() => existing.catch(() => undefined));
          if (running?.alive() === true) return running;
          if (servers.get(key) === existing) servers.delete(key);
        }
        let starting = servers.get(key);
        if (starting === undefined) {
          starting = Effect.runPromise(startFor(config, profileId, tmpDir, mcp));
          servers.set(key, starting);
        }
        const current = starting;
        return yield* Effect.tryPromise({
          try: () => current,
          catch: (error) => {
            if (servers.get(key) === current) servers.delete(key);
            return error instanceof AgentUnavailable
              ? error
              : unavailable(
                  `OpenCode didn't start: ${error instanceof Error ? error.message : String(error)}`,
                );
          },
        });
      });

    const open = openOpenCode(config, {
      server: serverFor,
      own: (key) => using.set(key, (using.get(key) ?? 0) + 1),
      release: async (key) => {
        const left = (using.get(key) ?? 1) - 1;
        if (left > 0) {
          using.set(key, left);
          return;
        }
        using.delete(key);
        const own = servers.get(key);
        servers.delete(key);
        await own?.then((running) => running.stop()).catch(() => undefined);
      },
    });

    const host: AgentHost = {
      kind: "opencode",
      capabilities: OPENCODE_CAPABILITIES,
      open,
      listModels: (options) =>
        options?.profileId !== undefined
          ? Effect.succeed([])
          : Effect.gen(function* () {
              const server = yield* serverFor(undefined);
              const models = yield* attempt("Couldn't list OpenCode's models", () =>
                server.client.models(homedir()),
              );
              return agentModels(models);
            }),
      listSessions: ({ cwd, limit }) =>
        Effect.gen(function* () {
          const server = yield* serverFor(undefined);
          const sessions = yield* attempt("Couldn't list OpenCode's sessions", () =>
            server.client.listSessions(cwd, limit ?? 50),
          );
          return sessions.map((each) => ({
            agentSessionId: each.id,
            title: each.title ?? "OpenCode session",
            updatedAt: each.updated ?? each.created ?? 0,
            ...(each.directory === undefined ? {} : { cwd: each.directory }),
          }));
        }),
      deleteSession: ({ cwd, agentSessionId }) =>
        Effect.gen(function* () {
          const { client } = yield* serverFor(undefined);
          const here = yield* attempt("Couldn't delete the OpenCode session", async () => {
            const found = await client.getSession(agentSessionId);
            if (found?.directory === undefined) return false;
            if ((await real(found.directory)) !== (await real(cwd))) return false;
            await client.deleteSession(agentSessionId);
            return true;
          });
          if (!here)
            return yield* new NotFound({
              entity: "session",
              id: agentSessionId,
              message: `No OpenCode session ${agentSessionId} in ${cwd}.`,
            });
        }),
      invalidateProfile: (profileId) =>
        Effect.promise(async () => {
          const keys = [...servers.keys()].filter(
            (key) => key === profileId || key.startsWith(`${profileId}\0`),
          );
          await Promise.all(
            keys.map((key) => {
              const server = servers.get(key);
              servers.delete(key);
              return server === undefined
                ? Promise.resolve()
                : server.then((running) => running.stop()).catch(() => undefined);
            }),
          );
        }),
    };
    return host;
  });

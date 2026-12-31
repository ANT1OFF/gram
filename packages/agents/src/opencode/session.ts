import {
  AgentUnavailable,
  AnswerUndelivered,
  ModeRefused,
  GATEWAY_PROVIDER_ID,
  gatewayModelForAgent,
  gatewayModelUsable,
  type AgentCapabilities,
  type AgentEvent,
  type AgentModel,
  type MessageId,
  type ModelRef,
  type PermissionMode,
  type ProfileId,
  type ReasoningVariant,
  type RequestAnswer,
  type UserInput,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { homedir } from "node:os";

import { refuseCommands } from "../commands-none.ts";
import type { GatewayCredentials } from "../gateway.ts";
import type { AgentHost, AgentSession, OpenSessionOptions, OutwardGate } from "../host.ts";
import { interruptNote, senderOf } from "../interruption.ts";
import { gateAsks, gateLevel, outwardKind } from "../outward.ts";
import type { OpenCodeClient } from "./client.ts";
import { makeOpenCodeMapper } from "./mapper.ts";
import {
  field,
  permissionOf,
  type OpenCodeEvent,
  type OpenCodeModel,
  type OpenCodeModelRef,
  type OpenCodePermission,
  type OpenCodePermissionReply,
  type OpenCodePermissionRule,
} from "./protocol.ts";
import { APP_TOOLS_SERVER_NAME } from "../app-tools.ts";
import { listsLeaveOut, narrowsMcp } from "../mcp-lists.ts";
import { openCodeMcpFor, withMcp, type OpenCodeMcp } from "./mcp.ts";
import type { OpenCodeServer, StartOpenCodeServer } from "./server.ts";
import { setTimeout as sleep } from "node:timers/promises";

export const OPENCODE_CAPABILITIES: AgentCapabilities = {
  fork: false,
  rewind: "none",
  steer: true,
  steerInterrupt: true,
  planMode: true,
  approvalScopes: ["once", "always"],
  userQuestions: false,
  costReporting: true,
  perTurnModel: true,
  reasoningEffort: false,
  listSessions: true,
  subagentStreams: false,
  stopTasks: false,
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

const rule = (
  action: string,
  effect: OpenCodePermissionRule["effect"],
): OpenCodePermissionRule => ({ action, resource: "*", effect });

const UNASKED = ["read", "glob", "grep", "skill", "websearch", "subagent"];
const ACTS = ["edit", "write", "shell", "webfetch", "external_directory"];

/**
 * The permission rules for a Gram mode, which the session holds and OpenCode's own `deny`
 * policies still outrank: the last matching rule wins, and no match asks. OpenCode runs no
 * sandbox, so only `bypassPermissions` runs commands unasked: `auto` asks as `default` does, and
 * `dontAsk` refuses whatever isn't a read, as Claude Code's does with nothing allowed beforehand.
 * `plan` reads and proposes; it can't edit, write or run anything. A subagent may be started in
 * every mode: OpenCode gives its session its parent's rules, so it is offered and asks the same.
 */
export const rulesFor = (mode: PermissionMode): ReadonlyArray<OpenCodePermissionRule> => {
  const unasked = [
    rule("*", mode === "dontAsk" ? "deny" : mode === "bypassPermissions" ? "allow" : "ask"),
    ...UNASKED.map((action) => rule(action, "allow")),
  ];
  switch (mode) {
    case "bypassPermissions":
      return [...unasked, ...ACTS.map((action) => rule(action, "allow"))];
    case "dontAsk":
      return [...unasked, ...ACTS.map((action) => rule(action, "deny"))];
    case "plan":
      return [
        ...unasked,
        ...["edit", "write", "shell"].map((action) => rule(action, "deny")),
        rule("webfetch", "ask"),
        rule("external_directory", "ask"),
      ];
    case "acceptEdits":
      return [
        ...unasked,
        rule("edit", "allow"),
        rule("write", "allow"),
        ...["shell", "webfetch", "external_directory"].map((action) => rule(action, "ask")),
      ];
    case "auto":
    case "default":
      return [...unasked, ...ACTS.map((action) => rule(action, "ask"))];
  }
};

const EXECUTION_ENDED = /^session\.execution\.(succeeded|failed|interrupted)$/;

const helperEnded = ({ type, data }: OpenCodeEvent): string | undefined =>
  EXECUTION_ENDED.test(type) ? field.string(data, "sessionID") : undefined;

const makeSubagentRuns = (sessionId: string, emit: (event: AgentEvent) => void) => {
  const titles = new Map<string, string>();
  const running = new Map<string, number>();
  const report = () =>
    emit({
      type: "backgroundTasks",
      tasks: [...running].map(([taskId, startedAt]) => ({
        taskId,
        kind: "subagent",
        description: titles.get(taskId) ?? "Helper agent",
        startedAt,
      })),
    });
  return {
    running: () => [...running.keys()],
    saw: ({ type, data }: OpenCodeEvent): void => {
      const id = field.string(data, "sessionID");
      if (id === undefined || id === sessionId) return;
      if (type === "session.created") {
        const parent = field.string(data, "parentID");
        if (parent !== sessionId && !titles.has(parent ?? "")) return;
        titles.set(id, field.string(data, "title") || "Helper agent");
      } else if (!titles.has(id)) return;
      if (type === "session.created" || type === "session.execution.started") {
        if (running.has(id)) return;
        running.set(id, Date.now());
        report();
      } else if (EXECUTION_ENDED.test(type)) {
        if (running.delete(id)) report();
      }
    },
  };
};

/**
 * The rules a session holds: its mode's, with the shell asking where the mode would run it unasked
 * while an outward gate is on, so that the adapter sees each command and lets through the ones the
 * gate doesn't ask about (`gateAllows`).
 */
export const sessionRules = (
  mode: PermissionMode,
  gate: OutwardGate | undefined,
): ReadonlyArray<OpenCodePermissionRule> => {
  const rules = rulesFor(mode);
  if (gate === undefined) return rules;
  return rules.map((each) =>
    each.action === "shell" && each.effect === "allow" ? rule("shell", "ask") : each,
  );
};

const setRulesBeforeListingChildren = async (
  client: OpenCodeClient,
  sessionId: string,
  rules: ReadonlyArray<OpenCodePermissionRule>,
): Promise<void> => {
  await client.setPermissions(sessionId, rules);
  const children = await client.children(sessionId);
  await Promise.all(children.map(({ id }) => setRulesBeforeListingChildren(client, id, rules)));
};

/**
 * Whether the adapter answers a shell request itself: the mode would have run the command unasked,
 * and the gate doesn't ask about it.
 */
export const gateAllows = (
  mode: PermissionMode,
  gate: OutwardGate | undefined,
  permission: Pick<OpenCodePermission, "action" | "resources">,
): boolean => {
  if (gate === undefined || permission.action !== "shell") return false;
  if (!rulesFor(mode).some((each) => each.action === "shell" && each.effect === "allow"))
    return false;
  const commands = permission.resources;
  return commands.length > 0 && commands.every((command) => !gateAsks(gate, outwardKind(command)));
};

/** OpenCode's own agents: `plan` reads and proposes, `build` does the work. */
export const agentFor = (mode: PermissionMode): string => (mode === "plan" ? "plan" : "build");

/** A Gram model id as OpenCode's model reference: `provider/model`, or the gateway's model. */
export const modelRefFor = (model: ModelRef | undefined): OpenCodeModelRef | undefined => {
  if (model === undefined || model.model === "") return undefined;
  if (model.profileId !== undefined) return { providerID: GATEWAY_PROVIDER_ID, id: model.model };
  const slash = model.model.indexOf("/");
  if (slash <= 0) return undefined;
  return { providerID: model.model.slice(0, slash), id: model.model.slice(slash + 1) };
};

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
}

const textOf = (input: UserInput): string => {
  const names = (input.attachments ?? []).map((attachment) => attachment.name);
  return names.length === 0 ? input.text : `${input.text}\n\n(Attached: ${names.join(", ")})`;
};

const replyFor = (answer: RequestAnswer): OpenCodePermissionReply | undefined => {
  if (answer.kind !== "approval") return undefined;
  if (answer.decision === "deny") return "reject";
  return answer.scope === "always" ? "always" : "once";
};

const serverKey = (
  profileId: ProfileId | undefined,
  owner: string | undefined,
  mcp?: OpenCodeMcp,
) =>
  owner === undefined
    ? (profileId ?? "")
    : `${profileId ?? ""}\0${owner}${mcp === undefined ? "" : `\0${mcp.fingerprint}`}`;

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

    const open = (options: OpenSessionOptions) =>
      Effect.gen(function* () {
        yield* refuseCommands("opencode", options);
        if (options.dreamFilesOnly === true || options.confineWrites === true)
          return yield* Effect.fail(
            unavailable("OpenCode can't keep a session's writes, shell and network bounded."),
          );
        const configured = (client: OpenCodeClient) =>
          attempt("Couldn't read which MCP servers OpenCode's config has", () =>
            client.configuredServers(options.cwd),
          );
        const theirs = narrowsMcp(options)
          ? yield* configured((yield* serverFor(options.model?.profileId)).client)
          : [];
        const mcp = openCodeMcpFor(options, theirs);
        const owner =
          options.tmpDir ?? (mcp === undefined ? undefined : `\u0001thread:${options.threadId}`);
        const ownKey =
          owner === undefined ? undefined : serverKey(options.model?.profileId, owner, mcp);
        if (ownKey !== undefined) {
          using.set(ownKey, (using.get(ownKey) ?? 0) + 1);
          yield* Effect.addFinalizer(() =>
            Effect.promise(async () => {
              const left = (using.get(ownKey) ?? 1) - 1;
              if (left > 0) {
                using.set(ownKey, left);
                return;
              }
              using.delete(ownKey);
              const own = servers.get(ownKey);
              servers.delete(ownKey);
              await own?.then((running) => running.stop()).catch(() => undefined);
            }),
          );
        }
        const server = yield* serverFor(options.model?.profileId, options.tmpDir, mcp, owner);
        const client: OpenCodeClient = server.client;
        if (narrowsMcp(options)) {
          const beyond = (yield* configured(client)).filter(
            (each) =>
              !(options.mcp !== undefined && each.name === APP_TOOLS_SERVER_NAME) &&
              listsLeaveOut(options, each),
          );
          if (beyond.length > 0)
            return yield* Effect.fail(
              unavailable(
                `OpenCode's own config gives it ${beyond.map(({ name }) => name).join(", ")}, which this thread's list of MCP servers leaves out and Gram couldn't turn off.`,
              ),
            );
        }
        let mode = options.permissionMode ?? "default";
        let changingMode = false;
        const gate = gateLevel(options.outwardGate);
        const model = modelRefFor(options.model);
        const resumed =
          options.resumeId === undefined
            ? undefined
            : yield* attempt("Couldn't read the OpenCode session", () =>
                client.getSession(options.resumeId!),
              );
        if (options.resumeId !== undefined && resumed === undefined)
          return yield* Effect.fail(
            new AgentUnavailable({
              agent: "opencode",
              reason: "session-not-found",
              message: "Couldn't resume the OpenCode session: OpenCode doesn't have it.",
            }),
          );
        const session =
          resumed ??
          (yield* attempt("Couldn't start an OpenCode session", () =>
            client.createSession({
              directory: options.cwd,
              agent: agentFor(mode),
              permissions: sessionRules(mode, gate),
              ...(model === undefined ? {} : { model }),
            }),
          ));
        if (resumed !== undefined) {
          yield* attempt("Couldn't set the session's permissions", () =>
            setRulesBeforeListingChildren(client, session.id, sessionRules(mode, gate)),
          );
          if (model !== undefined)
            yield* attempt("Couldn't set the session's model", () =>
              client.setModel(session.id, model),
            );
        }

        const events = yield* Queue.unbounded<AgentEvent>();
        const mapper = makeOpenCodeMapper({
          sessionId: session.id,
          newMessageId: config.newMessageId,
        });
        Queue.offerUnsafe(events, {
          type: "identity",
          agentSessionId: session.id,
          model: options.model?.model ?? "",
          tools: [],
          commands: [],
        });
        const helpers = makeSubagentRuns(session.id, (event) => Queue.offerUnsafe(events, event));
        const children = new Map<string, Promise<boolean>>();
        const answeredUnder = new Map<string, string>();
        const isHelper = (id: string): Promise<boolean> => {
          let known = children.get(id);
          if (known === undefined) {
            known = client.getSession(id).then(
              (info) => {
                const parent = info?.parentID;
                return parent !== undefined && (parent === session.id || isHelper(parent));
              },
              () => {
                children.delete(id);
                return false;
              },
            );
            children.set(id, known);
          }
          return known;
        };
        const onPermission = (event: OpenCodeEvent, under: string) => {
          if (event.type === "permission.asked") {
            const permission = permissionOf(event.data);
            if (permission === undefined) return;
            if (!changingMode && gateAllows(mode, gate, permission)) {
              void client.reply(under, permission.id, "once").catch((error: unknown) => {
                Queue.offerUnsafe(events, {
                  type: "notice",
                  level: "error",
                  message: `OpenCode didn't take Gram's answer: ${error instanceof Error ? error.message : String(error)}`,
                });
              });
              return;
            }
            answeredUnder.set(permission.id, under);
          } else {
            const requestId = event.data["requestID"];
            if (under !== session.id && answeredUnder.get(String(requestId)) !== under) return;
          }
          const data = { ...event.data, sessionID: session.id };
          for (const out of mapper.map({ ...event, data }, under !== session.id))
            Queue.offerUnsafe(events, out);
        };
        const abort = new AbortController();
        const ready = Promise.withResolvers<void>();
        const subscribed = client
          .subscribe((event) => {
            if (event.type === "server.connected") ready.resolve();
            if (event.type !== "permission.asked" && event.type !== "permission.replied") {
              helpers.saw(event);
              const ended = helperEnded(event);
              if (ended !== undefined && ended !== session.id)
                void isHelper(ended).then(() => {
                  for (const [requestID, under] of answeredUnder)
                    if (under === ended)
                      onPermission({ type: "permission.replied", data: { requestID } }, under);
                });
              for (const out of mapper.map(event)) Queue.offerUnsafe(events, out);
              return;
            }
            const from = typeof event.data["sessionID"] === "string" ? event.data["sessionID"] : "";
            if (from === session.id || from === "") {
              onPermission(event, session.id);
              return;
            }
            void isHelper(from).then((helper) => {
              if (helper) onPermission(event, from);
            });
          }, abort.signal)
          .then(
            () => {
              if (abort.signal.aborted) return;
              for (const out of mapper.interrupted()) Queue.offerUnsafe(events, out);
              Queue.offerUnsafe(events, {
                type: "ended",
                reason: "OpenCode closed its event stream",
              });
            },
            (error: unknown) => {
              ready.resolve();
              for (const out of mapper.interrupted()) Queue.offerUnsafe(events, out);
              Queue.offerUnsafe(events, {
                type: "ended",
                reason: `OpenCode's events stopped: ${error instanceof Error ? error.message : String(error)}`,
              });
            },
          );
        yield* Effect.addFinalizer(() =>
          Effect.promise(async () => {
            abort.abort();
            await subscribed;
          }),
        );
        yield* Effect.promise(() => Promise.race([ready.promise, sleep(5_000)]));
        const waiting = yield* attempt("Couldn't read the session's requests", () =>
          client.permissions(session.id),
        ).pipe(Effect.orElseSucceed(() => []));
        for (const permission of waiting)
          onPermission({ type: "permission.asked", data: { ...permission } }, session.id);

        const quietly = (what: string, run: () => Promise<unknown>) =>
          Effect.promise(() =>
            run().then(
              () => undefined,
              (error: unknown) => {
                Queue.offerUnsafe(events, {
                  type: "notice",
                  level: "error",
                  message: `${what}: ${error instanceof Error ? error.message : String(error)}`,
                });
              },
            ),
          );

        let preamble = resumed === undefined ? options.instructions : undefined;
        const opening = (text: string): string => {
          const first = preamble;
          preamble = undefined;
          return first === undefined || first === "" ? text : `${first}\n\n---\n\n${text}`;
        };
        const agentSession: AgentSession = {
          events: Stream.fromQueue(events),
          send: (input) =>
            quietly("OpenCode didn't take the message", () => {
              mapper.prompted();
              return client.prompt(session.id, opening(textOf(input)));
            }),
          steer: (input, steerOptions) =>
            steerOptions?.interrupt === true
              ? quietly("OpenCode didn't stop for the message", async () => {
                  await client.interrupt(session.id);
                  mapper.prompted();
                  await client.prompt(
                    session.id,
                    opening(`${textOf(input)}\n\n${interruptNote(senderOf(input))}`),
                  );
                })
              : quietly("OpenCode didn't take the message", () =>
                  client.prompt(session.id, opening(textOf(input)), "steer"),
                ),
          interrupt: quietly("OpenCode didn't stop", () =>
            Promise.all([session.id, ...helpers.running()].map((id) => client.interrupt(id))),
          ),
          respond: (requestId, answer) => {
            const decision = replyFor(answer);
            if (decision === undefined)
              return Effect.fail(
                new AnswerUndelivered({ message: "OpenCode only asks for approvals." }),
              );
            const message =
              answer.kind === "approval" && answer.decision === "deny" ? answer.message : undefined;
            return Effect.tryPromise({
              try: () =>
                client.reply(
                  answeredUnder.get(requestId) ?? session.id,
                  requestId,
                  decision,
                  message,
                ),
              catch: (error) =>
                new AnswerUndelivered({
                  message: error instanceof Error ? error.message : String(error),
                }),
            });
          },
          setMode: (next) =>
            Effect.tryPromise({
              try: async () => {
                changingMode = true;
                try {
                  await setRulesBeforeListingChildren(client, session.id, sessionRules(next, gate));
                  await client.setAgent(session.id, agentFor(next));
                } catch (error) {
                  await setRulesBeforeListingChildren(client, session.id, sessionRules(mode, gate))
                    .then(() => client.setAgent(session.id, agentFor(mode)))
                    .catch(() => {
                      Queue.offerUnsafe(events, {
                        type: "ended",
                        reason:
                          "OpenCode couldn't be put back in this thread's mode after a failed change.",
                      });
                    });
                  throw error;
                } finally {
                  changingMode = false;
                }
                mode = next;
              },
              catch: (error) =>
                new ModeRefused({
                  mode: next,
                  message: `OpenCode didn't change mode: ${error instanceof Error ? error.message : String(error)}`,
                }),
            }).pipe(Effect.tap(() => Queue.offer(events, { type: "mode", mode: next }))),
          setModel: (next) => {
            const ref = modelRefFor(next);
            return ref === undefined
              ? Effect.void
              : quietly("OpenCode didn't change model", () => client.setModel(session.id, ref));
          },
          processId: Effect.succeed(server.pid),
        };
        return agentSession;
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

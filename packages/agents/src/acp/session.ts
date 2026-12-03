import {
  AgentUnavailable,
  AnswerUndelivered,
  ModeRefused,
  RequestId,
  type AgentEvent,
  type PermissionMode,
  type RequestAnswer,
  type SlashCommand,
  type UserInput,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { randomUUID } from "node:crypto";

import type { AgentSession, OpenSessionOptions } from "../host.ts";
import { declineReason, interruptNote, senderOf } from "../interruption.ts";
import { gateLevel } from "../outward.ts";
import {
  acpFailure,
  baseMessageOf,
  messageOf,
  SESSION_INITIALIZE_PARAMS,
  signInProblem,
  type AcpAgentSpec,
  type AcpControls,
  type AcpHostConfig,
} from "./agent.ts";
import { AcpError, type AcpHandlers } from "./connection.ts";
import { promptOf } from "./content.ts";
import { elicitationForm, type ElicitationForm } from "./elicitation.ts";
import { type Json, record, records, text } from "./json.ts";
import type { AcpMapper } from "./mapper.ts";
import { offeredOptions, optionFor, type PermissionOption } from "./permissions.ts";
import { makeSubagents } from "./subagents.ts";

/** What a launch knows beside the working folder. */
export interface AcpLaunch {
  /** The session's other folders, which the agent reads too. */
  readonly additionalDirectories?: ReadonlyArray<string>;
  /** Tells the thread what it should know about how the agent signed in. */
  readonly notice?: (message: string) => void;
  /** The thread's own temp folder (`OpenSessionOptions.tmpDir`): its agent's `TMPDIR`. */
  readonly tmpDir?: string | undefined;
}

/**
 * Starts `spec`'s agent in `cwd`, connected through `handlers` and signed in as its env says, unless
 * the agent refuses its folders (`AcpAgentSpec.refuses`).
 */
export const launchAcp = (
  config: AcpHostConfig,
  spec: AcpAgentSpec,
  cwd: string,
  handlers: AcpHandlers,
  launch: AcpLaunch = {},
) =>
  Effect.gen(function* () {
    const refused = spec.refuses?.([cwd, ...(launch.additionalDirectories ?? [])]);
    if (refused !== undefined)
      return yield* Effect.fail(new AgentUnavailable({ agent: spec.kind, message: refused }));
    const binary = yield* config.binary;
    const inherited = yield* config.env;
    const env = launch.tmpDir === undefined ? inherited : { ...inherited, TMPDIR: launch.tmpDir };
    const extra = config.args === undefined ? [] : yield* config.args;
    return yield* Effect.try({
      try: () =>
        spec.signIn(
          config.start({ binary, args: [...spec.args, ...extra], env, cwd, handlers }),
          env,
          launch.notice ?? (() => {}),
        ),
      catch: (error) => acpFailure(spec, `${spec.name} didn't start`, error),
    });
  });

const mcpServersOf = (options: OpenSessionOptions, appToolsServer: string) => [
  ...(options.mcp === undefined
    ? []
    : [
        {
          type: "http",
          name: appToolsServer,
          url: options.mcp.url,
          headers: Object.entries(options.mcp.headers).map(([name, value]) => ({ name, value })),
        },
      ]),
  ...(options.mcpServer === undefined
    ? []
    : [{ type: "http", name: options.mcpServer.name, url: options.mcpServer.url, headers: [] }]),
];

/**
 * The thread's instructions as `session/new`, `session/resume` and `session/load` carry them: ACP's
 * client system prompt, appended to the agent's own, where the agent advertises it, else the
 * agent's own way (`AcpAgentSpec.instructionsMeta`).
 */
export const instructionsOf = (
  spec: Pick<AcpAgentSpec, "instructionsMeta">,
  capabilities: Json,
  instructions: string | undefined,
): Json => {
  const wanted = instructions?.trim();
  if (wanted === undefined || wanted === "") return {};
  return Predicate.isObject(record(capabilities["sessionCapabilities"])["systemPrompt"])
    ? { systemPrompt: { mode: "append", content: [{ type: "text", text: wanted }] } }
    : spec.instructionsMeta(wanted);
};

const LATITUDE: Readonly<Record<PermissionMode, number>> = {
  plan: 0,
  default: 1,
  acceptEdits: 2,
  auto: 3,
  dontAsk: 4,
  bypassPermissions: 5,
};

/**
 * Whether Gram follows the agent from `current` into `reported`, a mode it moved to on its own: to
 * one that lets no more run unasked, or out of plan mode into Ask, which Gram answers alike. Gram's
 * own answers (`AcpAgentSpec.autoAnswer`) then follow it; a looser move is the agent's alone.
 */
export const followsAgentMode = (current: PermissionMode, reported: PermissionMode): boolean =>
  LATITUDE[reported] <= LATITUDE[current] || (current === "plan" && reported === "default");

type Waiting =
  | {
      readonly kind: "approval";
      readonly options: ReadonlyArray<PermissionOption>;
      readonly answer: (result: Json) => void;
    }
  | {
      readonly kind: "question";
      readonly form: ElicitationForm;
      readonly answer: (result: Json) => void;
    };

const withdrawn = (waiting: Waiting): Json =>
  waiting.kind === "approval" ? { outcome: { outcome: "cancelled" } } : { action: "cancel" };

/**
 * A thread's session on `spec`'s agent: one agent process of its own, driven over the Agent Client
 * Protocol. The agent keeps the session; Gram resumes it by id.
 */
export const openAcpSession = (
  config: AcpHostConfig,
  spec: AcpAgentSpec,
  options: OpenSessionOptions,
) =>
  Effect.gen(function* () {
    const name = spec.name;
    const unavailable = (message: string) => new AgentUnavailable({ agent: spec.kind, message });
    if (options.dreamFilesOnly === true || options.confineWrites === true)
      return yield* Effect.fail(
        unavailable(`${name} can't keep a session's writes, shell and network bounded.`),
      );
    if (options.model?.profileId !== undefined)
      return yield* Effect.fail(unavailable(`${name} runs on its own sign-in, not a gateway.`));

    const events = yield* Queue.unbounded<AgentEvent>();
    const emit = (out: ReadonlyArray<AgentEvent>) => {
      for (const event of out) Queue.offerUnsafe(events, event);
    };
    let sessionId: string | undefined;
    let mapper: AcpMapper | undefined;
    let mode: PermissionMode = options.permissionMode ?? "default";
    const gate = gateLevel(options.outwardGate);
    const roots = [options.cwd, ...(options.additionalDirectories ?? [])];
    const appToolsServer = spec.appToolsServer();
    const pending = new Map<RequestId, Waiting>();
    const runLog = yield* FiberSet.makeRuntime();
    const logged = new Set<string>();
    const log = (message: string) => {
      runLog(
        Effect.logWarning(`ACP: ${message}`).pipe(
          Effect.annotateLogs({ agent: spec.kind, threadId: options.threadId }),
        ),
      );
    };
    const logOnce = (message: string) => {
      if (logged.has(message)) return;
      logged.add(message);
      log(message);
    };

    let commands: ReadonlyArray<SlashCommand> = [];
    let identity: Extract<AgentEvent, { type: "identity" }> | undefined;
    let controls: AcpControls | undefined;
    let model = "";
    let switching: PermissionMode | undefined;
    let subagents: ReturnType<typeof makeSubagents> | undefined;

    const agentMode = (modeId: string | undefined) => {
      if (modeId === undefined) return logOnce(`dropped a mode update without a mode`);
      if (controls === undefined || spec.modeOf === undefined) return;
      if (switching !== undefined && spec.modeOf(modeId, switching, gate) === undefined) return;
      const reported = spec.modeOf(modeId, mode, gate);
      if (reported === undefined || reported === mode) return;
      if (!followsAgentMode(mode, reported))
        return logOnce("kept Gram's mode over a looser one the agent moved to itself");
      mode = reported;
      Queue.offerUnsafe(events, { type: "mode", mode: reported });
    };

    const configChanged = (update: Json) => {
      if (!Array.isArray(update["configOptions"]))
        return logOnce(`dropped a config option update without options`);
      const configOptions = records(update["configOptions"]);
      const current = (category: string) => {
        const option = configOptions.find(
          (each) => each["category"] === category || each["id"] === category,
        );
        return option === undefined ? undefined : text(option["currentValue"]);
      };
      const reported = current("model");
      if (
        controls !== undefined &&
        reported !== undefined &&
        reported !== "" &&
        reported !== model
      ) {
        model = reported;
        controls.modelReported?.(reported);
        Queue.offerUnsafe(events, { type: "model", model: reported });
      }
      const modeId = current("mode");
      if (modeId !== undefined) agentMode(modeId);
    };

    const onUpdate = (params: Json) => {
      const update = record(params["update"]);
      const kind = text(update["sessionUpdate"]) ?? "";
      if (kind === "available_commands_update") {
        commands = spec.commandsOf(update);
        if (identity !== undefined) {
          identity = { ...identity, commands };
          Queue.offerUnsafe(events, identity);
        }
        return;
      }
      if (mapper === undefined || sessionId === undefined || subagents === undefined) return;
      const from = text(params["sessionId"]);
      if (from === undefined) return;
      if (kind === "subagent_update") {
        if (from !== sessionId && !subagents.known(from)) return;
        const result = subagents.update(from, update);
        if ("dropped" in result)
          return logOnce(`dropped a subagent_update update: ${result.dropped}`);
        return emit(result.events);
      }
      if (from !== sessionId) {
        if (subagents.known(from)) logOnce(`a subagent's own updates aren't shown`);
        return;
      }
      switch (kind) {
        case "current_mode_update":
          return agentMode(text(update["currentModeId"]));
        case "config_option_update":
          return configChanged(update);
        case "session_message":
        case "session_message_chunk":
          return logOnce(`dropped a ${kind} update: messages between sessions aren't shown`);
      }
      emit(mapper.update(update));
    };

    const elicit = (params: Json): Promise<unknown> => {
      const from = text(params["sessionId"]);
      if (
        mapper === undefined ||
        from === undefined ||
        (from !== sessionId && subagents?.known(from) !== true)
      )
        return Promise.reject(new AcpError(-32602, "Gram answers a form only in its own session"));
      const form = elicitationForm(params);
      if (form === undefined) {
        logOnce(`refused an elicitation Gram can't show as a form`);
        return Promise.reject(
          new AcpError(-32602, "Gram shows form elicitations of known fields only"),
        );
      }
      const asking = mapper;
      const toolCallId = from === sessionId ? text(params["toolCallId"]) : undefined;
      return new Promise((resolve) => {
        const requestId = RequestId.make(randomUUID());
        pending.set(requestId, { kind: "question", form, answer: resolve });
        emit(asking.question(requestId, form.questions, toolCallId));
      });
    };

    const handlers: AcpHandlers = {
      notification: (method, params) => {
        if (spec.updateMethods.includes(method)) onUpdate(params);
      },
      request: (method, params) => {
        if (method === "elicitation/create") return elicit(params);
        if (method !== "session/request_permission")
          return Promise.reject(new AcpError(-32601, `${method} is not supported`));
        const call = record(params["toolCall"]);
        const offered = offeredOptions(params);
        const from = text(params["sessionId"]);
        const child = from !== undefined && from !== sessionId ? from : undefined;
        const inherits = child === undefined || subagents?.inheritsFolders(child) === true;
        const own = spec.autoAnswer(mode, gate, call, roots, appToolsServer);
        const answer = own === "allow" && !inherits ? undefined : own;
        if (answer !== undefined) {
          const option = optionFor(offered, answer, "once");
          return Promise.resolve(
            option === undefined
              ? { outcome: { outcome: "cancelled" } }
              : { outcome: { outcome: "selected", optionId: option.optionId } },
          );
        }
        return new Promise((resolve) => {
          const requestId = RequestId.make(randomUUID());
          pending.set(requestId, { kind: "approval", options: offered, answer: resolve });
          if (mapper !== undefined)
            emit(
              mapper.permission(
                requestId,
                params,
                child === undefined
                  ? undefined
                  : subagents?.known(child) === true
                    ? subagents.label(child)
                    : "A subagent",
              ),
            );
        });
      },
    };

    const connection = yield* launchAcp(config, spec, options.cwd, handlers, {
      additionalDirectories: options.additionalDirectories ?? [],
      notice: (message) => Queue.offerUnsafe(events, { type: "notice", level: "warning", message }),
      tmpDir: options.tmpDir,
    });
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        for (const each of pending.values()) each.answer(withdrawn(each));
        pending.clear();
        await connection.stop();
      }),
    );

    const call = (what: string, method: string, params: Record<string, unknown>) =>
      Effect.tryPromise({
        try: () => connection.request(method, params),
        catch: (error) => acpFailure(spec, what, error),
      });

    const initialized = record(
      yield* call(`${name} didn't start`, "initialize", SESSION_INITIALIZE_PARAMS),
    );
    const capabilities = record(initialized["agentCapabilities"]);
    const base = {
      cwd: options.cwd,
      mcpServers: mcpServersOf(options, appToolsServer),
      ...spec.sessionParams(options),
      ...instructionsOf(spec, capabilities, options.instructions),
    };
    let opened: Json;
    if (options.resumeId !== undefined) {
      const resumable = record(capabilities["sessionCapabilities"])["resume"] !== undefined;
      opened = record(
        yield* call(
          `Couldn't resume the ${name} session`,
          resumable ? "session/resume" : "session/load",
          { ...base, sessionId: options.resumeId },
        ),
      );
      sessionId = options.resumeId;
    } else {
      opened = record(yield* call(`Couldn't start a ${name} session`, "session/new", base));
      sessionId = text(opened["sessionId"]);
      if (sessionId === undefined)
        return yield* Effect.fail(unavailable(`${name} didn't name its session.`));
    }
    const id = sessionId;
    subagents = makeSubagents(id);
    mapper = spec.mapper(id, config.newMessageId, appToolsServer, logOnce);
    const current = mapper;
    const own = yield* spec.setUp({
      connection,
      sessionId: id,
      opened,
      options,
      mode,
      gate,
      mapper: current,
      call,
    });

    controls = own;
    model = own.model;
    identity = { type: "identity", agentSessionId: id, model: own.model, tools: [], commands };
    Queue.offerUnsafe(events, identity);

    let turn: Promise<void> | undefined;
    const prompt = (input: UserInput) => {
      emit(current.started());
      const running = promptOf(input)
        .then(async (content) => {
          const refused = spec.refuses?.(roots);
          if (refused !== undefined) return emit(current.ended(undefined, refused));
          const result = await connection.request("session/prompt", {
            sessionId: id,
            prompt: content,
          });
          emit(current.ended(text(record(result)["stopReason"]), undefined, record(result)));
        })
        .catch((error: unknown) => {
          emit(
            current.ended(
              undefined,
              signInProblem(spec, baseMessageOf(error)) ? spec.signInMessage : messageOf(error),
            ),
          );
        });
      turn = running;
      void running.finally(() => {
        if (turn === running) turn = undefined;
      });
      return running;
    };

    void connection.ended.then((reason) => {
      for (const each of pending.values()) each.answer(withdrawn(each));
      pending.clear();
      Queue.offerUnsafe(events, { type: "ended", reason });
    });

    const cancel = () => {
      for (const [requestId, each] of pending) {
        each.answer(withdrawn(each));
        emit(current.resolved(requestId));
      }
      pending.clear();
      connection.notify("session/cancel", { sessionId: id });
    };

    const quietly = (what: string, run: () => Promise<unknown>) =>
      Effect.promise(() =>
        run().then(
          () => undefined,
          (error: unknown) => {
            Queue.offerUnsafe(events, {
              type: "notice",
              level: "error",
              message: `${what}: ${messageOf(error)}`,
            });
          },
        ),
      );

    const interject = own.interject;
    const agentSession: AgentSession = {
      events: Stream.fromQueue(events),
      send: (input) =>
        Effect.sync(() => {
          void prompt(input);
        }),
      steer: (input, steerOptions) =>
        steerOptions?.interrupt === true || turn === undefined || interject === undefined
          ? quietly(`${name} didn't stop for the message`, async () => {
              if (turn !== undefined) {
                cancel();
                await turn;
                void prompt({
                  ...input,
                  text: `${input.text}\n\n${interruptNote(senderOf(input))}`,
                });
                return;
              }
              void prompt(input);
            })
          : quietly(`${name} didn't take the message`, async () =>
              interject([...(await promptOf(input))], input.text),
            ),
      interrupt: Effect.sync(cancel),
      respond: (requestId, answer: RequestAnswer) => {
        const waiting = pending.get(requestId);
        if (waiting === undefined)
          return Effect.fail(new AnswerUndelivered({ message: `${name} isn't asking that now.` }));
        if (waiting.kind === "question") {
          if (answer.kind !== "question")
            return Effect.fail(
              new AnswerUndelivered({ message: `${name} asked a question, not for an approval.` }),
            );
          const read = waiting.form.read(answer.answers);
          if ("error" in read) return Effect.fail(new AnswerUndelivered({ message: read.error }));
          pending.delete(requestId);
          waiting.answer(read.response);
          emit(current.resolved(requestId));
          return Effect.void;
        }
        if (answer.kind !== "approval")
          return Effect.fail(
            new AnswerUndelivered({ message: `${name} asked for an approval, not a question.` }),
          );
        const option = optionFor(
          waiting.options,
          answer.decision === "deny" ? "deny" : "allow",
          answer.decision === "deny" ? undefined : answer.scope,
        );
        if (option === undefined)
          return Effect.fail(
            new AnswerUndelivered({ message: `${name} offered no option for that answer.` }),
          );
        pending.delete(requestId);
        waiting.answer({ outcome: { outcome: "selected", optionId: option.optionId } });
        emit(current.resolved(requestId));
        const why = declineReason(answer);
        return why === undefined || turn === undefined || interject === undefined
          ? Effect.void
          : quietly(`${name} didn't take why the call was declined`, async () =>
              interject([...(await promptOf({ text: why }))], why),
            );
      },
      setMode: (next) =>
        Effect.tryPromise({
          try: async () => {
            switching = next;
            try {
              await own.setMode(next, mode);
            } finally {
              switching = undefined;
            }
            mode = next;
          },
          catch: (error) =>
            new ModeRefused({
              mode: next,
              message: `${name} didn't change mode: ${messageOf(error)}`,
            }),
        }).pipe(Effect.tap(() => Queue.offer(events, { type: "mode", mode: next }))),
      setModel: (next) =>
        own.setModel(next).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              if (next.model !== "" && next.model !== "default") model = next.model;
            }),
          ),
          Effect.catch((error) =>
            Queue.offer(events, { type: "notice", level: "error", message: error.message }),
          ),
          Effect.asVoid,
        ),
      processId: Effect.succeed(connection.pid),
      ...(own.connectors === undefined ? {} : { connectors: own.connectors }),
    };
    return agentSession;
  });

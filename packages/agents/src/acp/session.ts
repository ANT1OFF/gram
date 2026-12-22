import {
  AgentUnavailable,
  AnswerUndelivered,
  ModeRefused,
  RequestId,
  type AgentCapabilities,
  type AgentEvent,
  type PermissionMode,
  type RequestAnswer,
  type SessionMcpServer,
  type SlashCommand,
} from "@gram/contracts";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { randomUUID } from "node:crypto";

import type { AgentSession, OpenSessionOptions } from "../host.ts";
import { declineReason, interruptNote, senderOf } from "../interruption.ts";
import { sharedServersFor } from "../mcp-lists.ts";
import { gateLevel } from "../outward.ts";
import { isSteerUnconfirmed } from "../steering.ts";
import {
  acpFailure,
  FORMS_INITIALIZE_PARAMS,
  formsOffered,
  messageOf,
  resumeFailure,
  SESSION_INITIALIZE_PARAMS,
  type AcpAgentSpec,
  type AcpHostConfig,
} from "./agent.ts";
import { ACP_LIMITS, budget, dropLog, quotable } from "./bounds.ts";
import { AcpError, OVERSIZED_FRAME, type AcpHandlers } from "./connection.ts";
import { promptOf } from "./content.ts";
import { elicitationForm, FORM_LIMITS, type ElicitationForm } from "./elicitation.ts";
import { type Json, record, text } from "./json.ts";
import type { AcpMapper } from "./mapper.ts";
import { offeredOptions, optionFor, type PermissionOption, withinScopes } from "./permissions.ts";
import { makeAcpTurns, type AcpTurns } from "./turn.ts";

type Waiting =
  | {
      readonly kind: "approval";
      readonly options: ReadonlyArray<PermissionOption>;
      readonly answer: (result: Json) => void;
    }
  | {
      readonly kind: "form";
      readonly form: ElicitationForm;
      readonly answer: (result: Json) => void;
    };

const WITHDRAWN: Readonly<Record<Waiting["kind"], Json>> = {
  approval: { outcome: { outcome: "cancelled" } },
  form: { action: "cancel" },
};

const isForm = (waiting: Waiting) => waiting.kind === "form";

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

const acpServerOf = (server: SessionMcpServer) =>
  server.type === "http"
    ? {
        type: "http",
        name: server.name,
        url: server.url,
        headers: Object.entries(server.headers ?? {}).map(([name, value]) => ({ name, value })),
      }
    : {
        name: server.name,
        command: server.command,
        args: [...server.args],
        env: Object.entries(server.env ?? {}).map(([name, value]) => ({ name, value })),
      };

/**
 * The servers an ACP session is given: Gram's app tools, the session's one `mcpServer`, and the
 * shared servers it keeps. Nothing from the user's own CLI configs: the agent runs in a home Gram
 * owns, so these are all it has.
 */
export const mcpServersOf = (options: OpenSessionOptions, appToolsServer: string) => [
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
  ...sharedServersFor(options, [appToolsServer]).map(acpServerOf),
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

const MODE_NAMES: Readonly<Record<PermissionMode, string>> = {
  default: "Ask",
  acceptEdits: "Accept edits",
  plan: "Plan",
  auto: "Auto",
  dontAsk: "Don't ask",
  bypassPermissions: "Bypass",
};

/**
 * Text from the agent with each address, command, argument and header or env value of `servers`
 * replaced by its server's name, as written and as JSON escapes it, so an agent that echoes the
 * config it was given never puts it in a log, an event or a thread. A one-character value is
 * replaced only where it stands quoted on its own (`"x"`), so ordinary words survive.
 */
export const scrubberFor = (servers: ReadonlyArray<Record<string, unknown>>) => {
  const values = servers.flatMap((server) => {
    const name = String(server["name"]);
    const pairs = [server["headers"], server["env"]].flatMap((list) =>
      Array.isArray(list) ? list.map((pair) => record(pair)["value"]) : [],
    );
    const args: ReadonlyArray<unknown> = Array.isArray(server["args"]) ? server["args"] : [];
    return [server["url"], server["command"], ...args, ...pairs].flatMap((value) =>
      typeof value === "string" && value !== "" ? [[value, name] as const] : [],
    );
  });
  const forms = values
    .flatMap(([value, name]) => {
      const escaped = JSON.stringify(value).slice(1, -1);
      return [
        [`"${escaped}"`, `"<${name}>"`],
        ...(value.length > 1
          ? [[escaped, `<${name}>`] as const, [value, `<${name}>`] as const]
          : []),
      ] as const;
    })
    .toSorted((a, b) => b[0].length - a[0].length);
  return (said: string): string =>
    forms.reduce((scrubbed, [form, name]) => scrubbed.replaceAll(form, name), said);
};

/** `error` with its message through `scrubberFor(servers)`. */
export const withoutServerConfig = (
  error: AgentUnavailable,
  servers: ReadonlyArray<Record<string, unknown>>,
): AgentUnavailable => {
  const message = scrubberFor(servers)(error.message);
  return message === error.message
    ? error
    : new AgentUnavailable({
        agent: error.agent,
        message,
        ...(error.reason === undefined ? {} : { reason: error.reason }),
      });
};

const AGENT_AT_WORK_UPDATES: ReadonlySet<string> = new Set([
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
]);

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

    const events = yield* Queue.unbounded<AgentEvent, Cause.Done>();
    let emitted = 0;
    const offer = (event: AgentEvent) => {
      emitted++;
      Queue.offerUnsafe(events, event);
    };
    const emit = (out: ReadonlyArray<AgentEvent>) => {
      for (const event of out) offer(event);
    };
    let sessionId: string | undefined;
    let mapper: AcpMapper | undefined;
    let activeTurns: AcpTurns | undefined;
    let mode: PermissionMode = options.permissionMode ?? "default";
    const pendingModes: PermissionMode[] = [];
    const approvalMode = () =>
      mode === "bypassPermissions"
        ? (pendingModes.find((requested) => requested !== "bypassPermissions") ?? mode)
        : mode;
    const gate = gateLevel(options.outwardGate);
    const roots = [options.cwd, ...(options.additionalDirectories ?? [])];
    const appToolsServer = spec.appToolsServer();
    const runLog = yield* FiberSet.makeRuntime();
    const log = (message: string) => {
      runLog(
        Effect.logWarning(`ACP: ${message}`).pipe(
          Effect.annotateLogs({ agent: spec.kind, threadId: options.threadId }),
        ),
      );
    };
    const pending = new Map<RequestId, Waiting>();
    const forms = formsOffered(spec, options);
    let takingForms = false;
    let closed = false;
    let formsThisTurn = 0;
    const dropForm = dropLog(log);
    const withdraw = (which: (waiting: Waiting) => boolean = () => true) => {
      for (const [requestId, waiting] of pending) {
        if (!which(waiting)) continue;
        pending.delete(requestId);
        waiting.answer(WITHDRAWN[waiting.kind]);
        if (mapper !== undefined) emit(mapper.resolved(requestId));
      }
    };
    const endForms = () => {
      takingForms = false;
      withdraw(isForm);
    };

    let commands: ReadonlyArray<SlashCommand> = [];
    let modeReported: ((modeId: unknown) => void) | undefined;
    let openingModeId: string | undefined;
    let identity: Extract<AgentEvent, { type: "identity" }> | undefined;
    const onUpdate = (params: Json) => {
      const update = record(params["update"]);
      if (update["sessionUpdate"] === "available_commands_update") {
        commands = spec.commandsOf(update);
        if (identity !== undefined) {
          identity = { ...identity, commands };
          offer(identity);
        }
        return;
      }
      if (mapper === undefined) return;
      if (text(params["sessionId"]) !== sessionId) return;
      if (update["sessionUpdate"] === "current_mode_update") {
        if (modeReported !== undefined) return modeReported(update["currentModeId"]);
        const modeId = text(update["currentModeId"]);
        if (modeId !== undefined) openingModeId = modeId;
        return;
      }
      const kind = text(update["sessionUpdate"]);
      if (kind !== undefined && AGENT_AT_WORK_UPDATES.has(kind))
        activeTurns?.noteActivity(text(update["toolCallId"]));
      emit(mapper.update(update));
    };

    const elicit = (params: Json): Promise<unknown> => {
      const form = forms ? elicitationForm(params, name) : undefined;
      if (mapper === undefined || text(params["sessionId"]) !== sessionId || form === undefined) {
        dropForm("elicitation/create", "it is no form of this session's that Gram can show");
        return Promise.reject(new AcpError(-32602, "Gram takes only forms it can show"));
      }
      const open = [...pending.values()].filter(isForm).length;
      if (closed || !takingForms || open >= FORM_LIMITS.open) {
        dropForm("elicitation/create", "it came outside a turn or past the forms open at once");
        return Promise.resolve(WITHDRAWN.form);
      }
      if (formsThisTurn >= FORM_LIMITS.perTurn) {
        dropForm("elicitation/create", "it came past the forms a turn may ask");
        return Promise.resolve(WITHDRAWN.form);
      }
      formsThisTurn += 1;
      const asking = mapper;
      return new Promise((resolve) => {
        const requestId = RequestId.make(randomUUID());
        pending.set(requestId, { kind: "form", form, answer: resolve });
        emit(asking.question(requestId, form.questions, text(params["toolCallId"]), form.message));
      });
    };

    const handlers: AcpHandlers = {
      notification: (method, params) => {
        if (spec.updateMethods.includes(method)) onUpdate(params);
      },
      request: (method, asked) => {
        if (method === "elicitation/create" || method === "session/request_permission")
          activeTurns?.noteActivity();
        if (method === "elicitation/create") return elicit(asked);
        if (method !== "session/request_permission")
          return Promise.reject(new AcpError(-32601, `${method} is not supported`));
        const params = withinScopes(asked, spec.capabilities.approvalScopes);
        const call = record(params["toolCall"]);
        const offered = offeredOptions(params);
        const own = spec.autoAnswer(
          approvalMode(),
          gate,
          call,
          roots,
          appToolsServer,
          text(params["sessionId"]),
        );
        if (own !== undefined) {
          const option = optionFor(offered, own, "once");
          return Promise.resolve(
            option === undefined
              ? { outcome: { outcome: "cancelled" } }
              : { outcome: { outcome: "selected", optionId: option.optionId } },
          );
        }
        return new Promise((resolve) => {
          const requestId = RequestId.make(randomUUID());
          pending.set(requestId, { kind: "approval", options: offered, answer: resolve });
          if (mapper !== undefined) emit(mapper.permission(requestId, params));
        });
      },
    };

    const connection = yield* launchAcp(config, spec, options.cwd, handlers, {
      additionalDirectories: options.additionalDirectories ?? [],
      notice: (message) => offer({ type: "notice", level: "warning", message }),
      tmpDir: options.tmpDir,
    });
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        takingForms = false;
        withdraw();
        await connection.stop();
      }),
    );

    const mcpServers = mcpServersOf(options, appToolsServer);
    const scrub = scrubberFor(mcpServers);
    const call = (
      what: string,
      method: string,
      params: Record<string, unknown>,
      failureOf: typeof resumeFailure = acpFailure,
    ) =>
      Effect.tryPromise({
        try: () => connection.request(method, params),
        catch: (error) =>
          withoutServerConfig(failureOf(spec, what, error, options.cwd), mcpServers),
      });

    const initialized = record(
      yield* call(
        `${name} didn't start`,
        "initialize",
        forms ? FORMS_INITIALIZE_PARAMS : SESSION_INITIALIZE_PARAMS,
      ),
    );
    const capabilities = record(initialized["agentCapabilities"]);
    const base = {
      cwd: options.cwd,
      mcpServers,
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
          resumeFailure,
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
    mapper = spec.mapper(id, config.newMessageId, appToolsServer, log);
    const current = mapper;
    const controls = yield* spec.setUp({
      connection,
      sessionId: id,
      initialized,
      opened,
      options,
      mode,
      gate,
      mapper: current,
      call,
    });
    current.setModel(controls.model);

    identity = { type: "identity", agentSessionId: id, model: controls.model, tools: [], commands };
    offer(identity);

    const turns = makeAcpTurns({
      name,
      sessionId: id,
      connection,
      spec,
      roots,
      mapper: current,
      scrub,
      emit,
      isClosed: () => closed,
      hasPendingRequests: () => pending.size > 0,
      onStart: () => {
        corrections.reset();
        stopped = false;
        takingForms = !closed;
        formsThisTurn = 0;
      },
      onEnd: endForms,
      ensureMode: async () => {
        if (agentModeId !== spec.modeIdFor(mode, gate)) await withinCorrectionTime(putBack());
      },
    });
    activeTurns = turns;

    let modeQueue: Promise<unknown> = Promise.resolve();
    const inMode = <T>(run: () => Promise<T>): Promise<T> => {
      const next = modeQueue.then(run, run);
      modeQueue = next.catch(() => undefined);
      return next;
    };
    let switchingTo: PermissionMode | undefined;
    let agentModeId: string | undefined = openingModeId ?? spec.modeIdFor(mode, gate);
    let reports = 0;
    const corrections = budget(ACP_LIMITS.modeCorrections);
    const dropMode = dropLog(log);
    let correcting: Promise<void> | undefined;
    let again = false;
    let stopped = false;
    const setAgentMode = async (modeId: string) => {
      const before = reports;
      await connection.request("session/set_mode", { sessionId: id, modeId });
      if (reports === before) agentModeId = modeId;
    };
    const correctionMs = spec.modeCorrectionMs ?? ACP_LIMITS.modeCorrectionMs;
    const withinCorrectionTime = (waiting: Promise<void>): Promise<void> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      return Promise.race([
        waiting,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, correctionMs);
        }),
      ]).finally(() => clearTimeout(timer));
    };
    const correct = (): Promise<void> =>
      inMode(async () => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("it didn't answer in time")), correctionMs);
        });
        try {
          await Promise.race([setAgentMode(spec.modeIdFor(mode, gate)), late]);
        } finally {
          clearTimeout(timer);
        }
      }).catch((error: unknown) => {
        emit([
          {
            type: "notice",
            level: "error",
            message: `${name} didn't go back to the thread's mode: ${messageOf(error)}`,
          },
        ]);
      });
    const putBack = (): Promise<void> => {
      if (correcting !== undefined) {
        again = true;
        return correcting;
      }
      const running = (async () => {
        do {
          again = false;
          await correct();
        } while (again && agentModeId !== spec.modeIdFor(mode, gate));
      })();
      correcting = running.finally(() => {
        correcting = undefined;
      });
      return correcting;
    };
    modeReported = (reported) => {
      const modeId = text(reported);
      if (modeId === undefined || modeId === "" || modeId.length > ACP_LIMITS.text)
        return dropMode("current_mode_update", "it names no mode Gram can read");
      reports += 1;
      agentModeId = modeId;
      if (modeId === spec.modeIdFor(mode, gate)) return;
      if (switchingTo !== undefined && modeId === spec.modeIdFor(switchingTo, gate)) return;
      if (!corrections.take()) {
        if (stopped || !turns.running()) return;
        stopped = true;
        emit([
          {
            type: "notice",
            level: "error",
            message: `${name} kept leaving the thread's mode, so Gram stopped the turn.`,
          },
        ]);
        cancel();
        return;
      }
      emit([
        {
          type: "notice",
          level: "warning",
          message: `${name} moved itself to its “${quotable(modeId, ACP_LIMITS.kind)}” mode; Gram is putting it back in ${MODE_NAMES[mode]}, the thread's mode.`,
        },
      ]);
      void putBack();
    };

    void connection.ended.then((reason) => {
      closed = true;
      takingForms = false;
      withdraw();
      const atRest = !turns.running() && connection.exitedCleanly?.() === true;
      emit(current.exited());
      if (reason === OVERSIZED_FRAME) offer({ type: "notice", level: "error", message: reason });
      offer({
        type: "ended",
        reason: reason === undefined ? reason : scrub(reason),
        ...(atRest ? { clean: true } : {}),
      });
      Queue.endUnsafe(events);
    });

    const cancel = () => {
      turns.markCancelled();
      takingForms = false;
      withdraw();
      connection.notify("session/cancel", { sessionId: id });
    };

    const quietly = (what: string, run: () => Promise<unknown>) =>
      Effect.promise(() =>
        run().then(
          () => undefined,
          (error: unknown) => {
            offer({
              type: "notice",
              level: "error",
              message: `${what}: ${scrub(messageOf(error))}`,
            });
          },
        ),
      );

    const interject = controls.interject;
    const steerByPrompt = controls.steerByPrompt ?? spec.steerByPrompt === true;
    const sessionCapabilities: AgentCapabilities =
      spec.capabilities.steer && !steerByPrompt && interject === undefined
        ? { ...spec.capabilities, steer: false }
        : spec.capabilities;
    const agentSession: AgentSession = {
      ...(spec.kind === "antigravity" ? { antigravityConversationId: id } : {}),
      events: Stream.fromQueue(events),
      eventsEmitted: () => emitted,
      capabilities: sessionCapabilities,
      send: (input) =>
        Effect.sync(() => {
          void turns.start(input);
        }),
      steer: (input, steerOptions) => {
        const restartWithInterrupt = () =>
          quietly(`${name} didn't stop for the message`, async () => {
            const running = turns.current();
            if (running !== undefined) {
              cancel();
              await running;
              void turns.start({
                ...input,
                text: `${input.text}\n\n${interruptNote(senderOf(input))}`,
              });
              return;
            }
            void turns.start(input);
          });
        if (steerOptions?.interrupt === true) return restartWithInterrupt();
        if (steerByPrompt) {
          return Effect.tryPromise({
            try: () => turns.steerByPrompt(input),
            catch: (error) =>
              isSteerUnconfirmed(error)
                ? error
                : new Error(`${name} didn't take the message: ${scrub(messageOf(error))}`),
          }).pipe(Effect.orDie);
        }
        if (spec.capabilities.steer && interject === undefined) {
          return Effect.die(
            new Error(`${name} doesn't support mid-turn steering on this CLI version`),
          );
        }
        if (!turns.running() || interject === undefined) return restartWithInterrupt();
        return quietly(`${name} didn't take the message`, async () =>
          interject([...(await promptOf(input))], input.text),
        );
      },
      interrupt: Effect.sync(cancel),
      respond: (requestId, answer: RequestAnswer) => {
        const waiting = pending.get(requestId);
        if (waiting === undefined)
          return Effect.fail(new AnswerUndelivered({ message: `${name} isn't asking that now.` }));
        if (waiting.kind === "form") {
          if (answer.kind !== "question")
            return Effect.fail(
              new AnswerUndelivered({ message: `${name} asked for a form, not an approval.` }),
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
            new AnswerUndelivered({ message: `${name} asked for an approval, not a form.` }),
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
        return why === undefined || !turns.running() || interject === undefined
          ? Effect.void
          : quietly(`${name} didn't take why the call was declined`, async () =>
              interject([...(await promptOf({ text: why }))], why),
            );
      },
      setMode: (next) =>
        Effect.tryPromise({
          try: () => {
            pendingModes.push(next);
            return inMode(async () => {
              switchingTo = next;
              const before = reports;
              try {
                await controls.setMode(next, mode);
              } catch (error) {
                if (agentModeId !== spec.modeIdFor(mode, gate)) void putBack();
                throw error;
              } finally {
                switchingTo = undefined;
                pendingModes.shift();
              }
              mode = next;
              if (reports === before) agentModeId = spec.modeIdFor(next, gate);
              else if (agentModeId !== spec.modeIdFor(next, gate)) void putBack();
            });
          },
          catch: (error) =>
            new ModeRefused({
              mode: next,
              message: `${name} didn't change mode: ${messageOf(error)}`,
            }),
        }).pipe(Effect.tap(() => Effect.sync(() => offer({ type: "mode", mode: next })))),
      ...(spec.kind === "antigravity" ? { confirmedModel: () => controls.model } : {}),
      setModel: (next) =>
        controls.setModel(next).pipe(
          Effect.catch((error) =>
            Effect.sync(() => offer({ type: "notice", level: "error", message: error.message })),
          ),
          Effect.tap(() =>
            Effect.sync(() => {
              if (spec.kind !== "antigravity" || !identity) return;
              identity = { ...identity, model: controls.model };
              offer(identity);
            }),
          ),
          Effect.asVoid,
        ),
      processId: Effect.succeed(connection.pid),
      ...(controls.connectors === undefined ? {} : { connectors: controls.connectors }),
    };
    return agentSession;
  });

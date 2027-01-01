import {
  claudeServerEntry,
  describeClaudeEntry,
  type AgentHost,
  type AgentSession,
  type AppTool,
  type OpenSessionOptions,
  outwardLogFor,
} from "@gram/agents";
import {
  type AgentEvent,
  type AgentKind,
  AgentUnavailable,
  AnswerUndelivered,
  type AppToolError,
  type ConfiguredServer,
  type GramUIMessageChunk,
  InterruptHung,
  MessageId,
  type ModelRef,
  ModeRefused,
  type PermissionMode,
  type RequestAnswer,
  RequestId,
  type SlashCommand,
  type ThreadId,
  type UserInput,
} from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { AgentHosts } from "./agent-hosts.ts";
import {
  fakeCapabilities,
  FAKE_MODELS,
  type FakeMcpServers,
  rejectedSteer,
  runServedTool,
} from "./fake-agent-kit.ts";
export { FAKE_CAPABILITIES, type FakeMcpServers, makeFakeMcpCli } from "./fake-agent-kit.ts";
import {
  COMMAND,
  COMMAND_LINE_GAP,
  commandSteps,
  STREAM,
  STREAM_DELTA_GAP,
  streamDeltas,
  WORK,
  workSteps,
} from "./fake-streams.ts";
import { setTimeout as sleep } from "node:timers/promises";

type InterruptBehavior = "complete" | "hang" | "fail";

/** One opened session, as the test sees it. */
export interface FakeSession {
  /** Everything the runtime opened the session with: `instructions`, `outwardGate`, `audience`, … */
  readonly options: OpenSessionOptions;
  readonly agentSessionId: string;
  readonly sent: Array<UserInput>;
  /** The `messageId` passed with each send, in order. */
  readonly sentIds: Array<string | undefined>;
  readonly steered: Array<UserInput>;
  /** For each of `steered`, whether it was sent to interrupt the turn. */
  readonly steeredInterrupt: Array<boolean>;
  readonly responses: Array<{ requestId: RequestId; answer: RequestAnswer }>;
  readonly modes: Array<PermissionMode>;
  /**
   * The mode each of `sent` went out in, as a real adapter takes it at send: the last `setMode`,
   * else the mode the open reported (`setAutoOpenReport`), else the one it opened in.
   */
  readonly sentModes: Array<PermissionMode>;
  readonly models: Array<ModelRef>;
  readonly switchStartupAccepts: string[];
  switchStopPrepared: boolean;
  /** `reconnect:<name>`, `enable:<name>:<bool>` and `authenticate:<name>`, in order. */
  readonly connectorCalls: Array<string>;
  /** Each `addDirectories` call's folders. */
  readonly directories: Array<ReadonlyArray<string>>;
  interrupts: number;
  /** How often the tool gate was closed (`closeToolGate`). */
  gateCloses: number;
  /** Tool calls the closed gate refused before they ran, by tool call id. */
  readonly refusedTools: Array<string>;
  /**
   * The tool calls admitted and not finished each time the session was interrupted: an interrupt
   * after the gate closed always finds none.
   */
  readonly runningAtInterrupt: Array<ReadonlyArray<string>>;
  /** How often the runtime asked for the background tasks to be stopped. */
  backgroundStops: number;
  /** The task ids `stopTask` was asked to stop, in order. */
  readonly taskStops: Array<string>;
  /** The session has started closing, which takes `setCloseDelay`'s delay. */
  closing: boolean;
  closed: boolean;
  emit(...events: ReadonlyArray<AgentEvent>): Effect.Effect<void>;
  /** Ends the event stream as an agent process that exits on its own does, after `events`. */
  end(...events: ReadonlyArray<AgentEvent>): Effect.Effect<void>;
  /** A short assistant reply followed by `turnEnd{completed}` and `status idle`. */
  completeTurn(text?: string): Effect.Effect<void>;
  /**
   * Runs one of the thread's app tools as the agent would, looked up for the session's audience,
   * with no approval card and no transcript. It can call back into the runtime, so don't await it
   * from anything that holds the thread's lock.
   */
  callTool(name: string, input: unknown): Effect.Effect<unknown, AppToolError>;
  /**
   * Writes the outward log line a harness that sees each call first writes before letting it run
   * (`outwardLogFor`'s `starting`), as Claude's `PreToolUse` hook does; nothing streams with it.
   */
  outwardStarting(call: string, toolName: string, input: unknown): void;
}

export interface FakeAgentControlShape {
  readonly sessions: ReadonlyArray<FakeSession>;
  /** The past session ids `deleteSession` was asked to delete. */
  readonly deletedSessions: ReadonlyArray<string>;
  /** `archive:<id>` or `unarchive:<id>` for each `setSessionArchived`, in order. */
  readonly archiveMarks: ReadonlyArray<string>;
  /** `<agent>:add:<scope>:<name>` and `<agent>:remove:<scope>:<name>` for each host config write. */
  readonly mcpConfigCalls: ReadonlyArray<string>;
  /** The agent of each host MCP config list started, in order. */
  readonly mcpLists: ReadonlyArray<AgentKind>;
  /**
   * `<agent>:<profileId>` (no profile: `<agent>:`) for each host `reloadConfig`, and `<agent>:*`
   * for each `reloadAllConfig`, in order.
   */
  readonly configReloads: ReadonlyArray<string>;
  /** When set, a host's MCP config reads and writes fail with this message, as a config it can't parse. */
  setMcpConfigFailure(message: string | undefined): Effect.Effect<void>;
  /**
   * How long a session's connector status and a host's MCP config list take from now on, like a
   * Claude thread busy connecting its servers or a Codex app-server slow to start.
   */
  setMcpReadDelay(delay: Duration.Input | undefined): Effect.Effect<void>;
  /** The newest session for a thread; dies if there is none. */
  latest(threadId: ThreadId): Effect.Effect<FakeSession>;
  setInterruptBehavior(behavior: InterruptBehavior): Effect.Effect<void>;
  /** How long sessions opened from now on take to close, like an agent process slow to exit. */
  setCloseDelay(delay: Duration.Input | undefined): Effect.Effect<void>;
  /** How long opening takes from now on, like `claude` slow to initialise. */
  setOpenDelay(delay: Duration.Input | undefined): Effect.Effect<void>;
  /** When set, `respond` fails with this message unrecorded, like an agent the answer didn't reach. */
  setRespondFailure(message: string | undefined): Effect.Effect<void>;
  /**
   * When on, `steer` dies instead of recording the input, like an agent that rejected it;
   * `"unconfirmed"` dies `SteerUnconfirmed`, like one that may or may not have taken it.
   */
  setSteerFails(on: boolean | "unconfirmed"): Effect.Effect<void>;
  /** While set, `steer` waits on it before it answers, like an agent slow to show it took the input. */
  setSteerHold(hold: Effect.Effect<void> | undefined): Effect.Effect<void>;
  /**
   * When on, `send` never returns and records nothing, like an agent process killed before it took
   * the input: the window a crash leaves between the runtime's handing it over and the agent's.
   */
  setSendHangs(on: boolean): Effect.Effect<void>;
  /**
   * Refuses the sends `refuse` matches as Codex refuses a rejected `turn/start`: a notice, the
   * turn ended in error and idle, and no turn start, so the input never reached a turn.
   */
  setSendRefusal(
    refuse: ((input: UserInput) => boolean) | undefined,
    events?: ReadonlyArray<AgentEvent>,
  ): Effect.Effect<void>;
  /** The `steer` capability sessions opened from now on report; `false` for an agent that can't. */
  setSteerCapability(supported: boolean): Effect.Effect<void>;
  /** Whether sessions opened from now on have a tool gate (`closeToolGate`); Codex has none. */
  setToolGate(supported: boolean): Effect.Effect<void>;
  /** Modes `setMode` refuses from now on, like Claude Code with bypass disabled by policy. */
  setRefusedModes(modes: ReadonlyArray<PermissionMode>): Effect.Effect<void>;
  /** How long `setMode` takes to apply this mode from now on, so a later pick can try to overtake. */
  setModeDelay(mode: PermissionMode, delay: Duration.Input): Effect.Effect<void>;
  /** When set, `open` fails with `AgentUnavailable`. */
  setSwitchStopFailure(message: string | undefined): Effect.Effect<void>;
  setSwitchStopDelay(delay: Duration.Input | undefined): Effect.Effect<void>;
  setModelDiscoveryFailure(message: string | undefined): Effect.Effect<void>;
  /** `undefined`: a harness with no switch at all, as OpenCode's host. */
  setSwitchCapability(supported: boolean | undefined): Effect.Effect<void>;
  setNativeGateReady(ready: boolean): Effect.Effect<void>;
  /** What every host answers `autoReviewReady` with; off until set. */
  setAutoReviewReady(ready: boolean): Effect.Effect<void>;
  /** The commands every session opened from now on says it takes; a test adds to it. */
  readonly commands: Array<SlashCommand>;
  setUnavailable(message: string | undefined): Effect.Effect<void>;
  /**
   * A session of `agent` opened in `auto` reports `mode` before its identity, as Codex does for a
   * build without a usable Auto, `gapMs` of real time before it, so whoever hears the report acts
   * on it before the session is confirmed. Off with `undefined`.
   */
  setAutoOpenReport(
    agent: AgentKind,
    mode: PermissionMode | undefined,
    gapMs?: number,
  ): Effect.Effect<void>;
  /**
   * Like `claude --resume`: when on, opening with `resumeId` fails unless that session was sent a
   * message, since only then does a transcript exist. With `freshFailure`, an open that resumes
   * nothing then fails with it, as an agent that won't start afresh either.
   */
  setResumeNeedsTranscript(on: boolean, freshFailure?: string): Effect.Effect<void>;
  /** Drops a session's transcript, as when Claude Code cleans up an old one. */
  forgetTranscript(sessionId: string): Effect.Effect<void>;
  /** Puts an older copy of a session's transcript in its place, without what `messageId` said. */
  forgetSaid(messageId: string): Effect.Effect<void>;
}

export class FakeAgentControl extends Context.Service<FakeAgentControl, FakeAgentControlShape>()(
  "@gram/server/FakeAgentControl",
) {}

export interface FakeAgentOptions {
  /**
   * `echo`: every send completes a turn on its own with "echo: <input>", so the UI and e2e can run
   * without a script. An input containing `/approve` first asks to run a fake Bash command; one
   * containing `/tool` thinks, reads, runs and edits before replying, paced by `toolStepDelay`;
   * `/stream{N}` replies with N words of markdown in small deltas 20 ms apart, as a model streams;
   * `/command{N}` runs a command that prints N lines 10 ms apart, as Codex reports one;
   * `/work{N,ms,bytes}` works as an agent does: N tool calls, one every `ms`, each printing `bytes`;
   * `/cd <path>` reports the agent working in `<path>`; and `/call <tool> <json>` runs one of the
   * thread's app tools and replies `echo: <tool> → <JSON result>` or `echo: <tool> → error: <why>`.
   * Absent: sends only report `running`, and tests drive the rest.
   */
  readonly reply?: "echo";
  /** Pause between the steps of a `/tool` turn, so the activity line shows live. */
  readonly toolStepDelay?: Duration.Input;
  /** Servers the fake `claude mcp` added, listed as connected by every session. */
  readonly mcpServers?: FakeMcpServers;
}

const replyChunks = (
  text: string,
  said?: { readonly agent: AgentKind; readonly model: string },
): ReadonlyArray<AgentEvent> => {
  const messageId = MessageId.make(`reply-${randomUUID()}`);
  const half = Math.ceil(text.length / 2);
  return [
    {
      type: "chunk",
      messageId,
      chunk: {
        type: "start",
        messageId,
        messageMetadata: {
          ...said,
          agentMessageIds: [`sdk-${randomUUID()}`, `sdk-${randomUUID()}`],
        },
      },
    },
    { type: "chunk", messageId, chunk: { type: "text-start", id: "t" } },
    {
      type: "chunk",
      messageId,
      chunk: { type: "text-delta", id: "t", delta: text.slice(0, half) },
    },
    { type: "chunk", messageId, chunk: { type: "text-delta", id: "t", delta: text.slice(half) } },
    { type: "chunk", messageId, chunk: { type: "text-end", id: "t" } },
    { type: "chunk", messageId, chunk: { type: "finish" } },
    { type: "usage", tokens: { inputTokens: text.length, outputTokens: text.length }, costUsd: 0 },
    { type: "turnEnd", reason: "completed" },
    { type: "status", status: "idle" },
  ];
};

const CALL = /\/call\s+([\w-]+)(?:\s+([\s\S]+))?/;

const toolTurnSteps = (cwd: string, reply: string): ReadonlyArray<ReadonlyArray<AgentEvent>> => {
  const messageId = MessageId.make(`tools-${randomUUID()}`);
  const chunk = (value: GramUIMessageChunk): AgentEvent => ({
    type: "chunk",
    messageId,
    chunk: value,
  });
  const tool = (toolName: string, input: Record<string, unknown>): ReadonlyArray<AgentEvent> => {
    const toolCallId = `toolu_${randomUUID()}`;
    return [
      chunk({ type: "tool-input-start", toolCallId, toolName, providerExecuted: true }),
      chunk({ type: "tool-input-available", toolCallId, toolName, input, providerExecuted: true }),
      chunk({ type: "tool-output-available", toolCallId, output: "ok", providerExecuted: true }),
    ];
  };
  return [
    [
      chunk({ type: "start", messageId }),
      chunk({ type: "reasoning-start", id: "r" }),
      chunk({ type: "reasoning-delta", id: "r", delta: "Planning the change" }),
      chunk({ type: "reasoning-end", id: "r" }),
    ],
    tool("Read", { file_path: join(cwd, "src", "app.ts") }),
    tool("Bash", { command: "pnpm test", description: "Run the tests" }),
    tool("Edit", { file_path: join(cwd, "src", "app.ts"), old_string: "a", new_string: "b" }),
    [
      ...tool("Edit", {
        file_path: join(cwd, "src", "app.test.ts"),
        old_string: "a",
        new_string: "b",
      }),
      chunk({ type: "finish" }),
    ],
    replyChunks(reply),
  ];
};

/**
 * A scripted `AgentHost` for tests and the headless e2e server. On open it emits `identity` then
 * `status idle`; on send it emits `status running`, then either the echo reply or nothing.
 */
export const makeFakeAgentAdapter = (
  options: FakeAgentOptions = {},
): Layer.Layer<AgentHosts | FakeAgentControl> =>
  Layer.effectContext(
    Effect.sync(() => {
      const sessions: Array<FakeSession> = [];
      const deletedSessions: Array<string> = [];
      const archiveMarks: Array<string> = [];
      let interruptBehavior: InterruptBehavior = "complete";
      let steerFails: boolean | "unconfirmed" = false;
      let steerHold: Effect.Effect<void> | undefined;
      let sendHangs = false;
      let closeDelay: Duration.Input | undefined;
      let mcpReadDelay: Duration.Input | undefined;
      const mcpRead = <A, E>(read: Effect.Effect<A, E>) =>
        Effect.suspend(() =>
          mcpReadDelay === undefined ? read : Effect.sleep(mcpReadDelay).pipe(Effect.andThen(read)),
        );
      let switchStopFailure: string | undefined;
      let switchStopDelay: Duration.Input | undefined;
      let switchCapability: boolean | undefined = true;
      let nativeGateReady = false;
      let autoReviewReady = false;
      const commands: Array<SlashCommand> = [];
      let modelDiscoveryFailure: string | undefined;
      const releasedSwitches = new Set<string>();
      const neverStartedSwitches = new Set<string>();
      const usedStartups = new Set<string>();
      let openDelay: Duration.Input | undefined;
      let sendRefusal: ((input: UserInput) => boolean) | undefined;
      let refusalEvents: ReadonlyArray<AgentEvent> | undefined;
      let refusedModes: ReadonlyArray<PermissionMode> = [];
      let respondFailure: string | undefined;
      const modeDelays = new Map<PermissionMode, Duration.Input>();
      let steerSupported = true;
      let toolGateSupported = true;
      let unavailable: string | undefined;
      const autoOpenReports = new Map<AgentKind, { mode: PermissionMode; gapMs: number }>();
      let [resumeNeedsTranscript, freshOpenFailure] = [false, undefined as string | undefined];
      const transcripts = new Set<string>();
      const forgotten = new Set<string>();
      let replies = 0;

      const open = (openOptions: OpenSessionOptions) =>
        Effect.gen(function* () {
          if (openOptions.switchStartup !== undefined) {
            if (usedStartups.has(openOptions.switchStartup))
              return yield* new AgentUnavailable({
                agent: "claude",
                message: "This switch startup attempt was already used.",
              });
            usedStartups.add(openOptions.switchStartup);
          }
          if (unavailable !== undefined) {
            if (openOptions.switchStartup !== undefined)
              neverStartedSwitches.add(openOptions.switchStartup);
            return yield* new AgentUnavailable({ agent: "claude", message: unavailable });
          }
          if (openDelay !== undefined) yield* Effect.sleep(openDelay);
          const { resumeId } = openOptions;
          if (freshOpenFailure !== undefined && resumeId === undefined)
            return yield* new AgentUnavailable({ agent: "claude", message: freshOpenFailure });
          if (resumeNeedsTranscript && resumeId !== undefined && !transcripts.has(resumeId)) {
            return yield* new AgentUnavailable({
              agent: "claude",
              reason: "session-not-found",
              message: `No conversation found with session ID: ${resumeId}`,
            });
          }
          const queue = yield* Queue.unbounded<AgentEvent, Cause.Done>();
          const scope = yield* Effect.scope;
          const outwardLog = outwardLogFor(
            openOptions.outwardLog,
            openOptions.model?.agent ?? "claude",
          );
          outwardLog.opened(true);
          const agentSessionId =
            resumeId !== undefined && openOptions.fork !== true
              ? resumeId
              : (openOptions.sessionId ?? `fake-session-${sessions.length + 1}`);
          const admitted = new Set<string>();
          const refused = new Set<string>();
          let gateOpen = true;
          const throughGate = (event: AgentEvent): ReadonlyArray<AgentEvent> => {
            if (event.type === "turnEnd") {
              admitted.clear();
              gateOpen = true;
              return [event];
            }
            if (event.type !== "chunk") return [event];
            const { chunk } = event;
            if (chunk.type === "tool-input-start" || chunk.type === "tool-input-available") {
              if (refused.has(chunk.toolCallId)) return [];
              if (admitted.has(chunk.toolCallId)) return [event];
              if (!gateOpen) {
                refused.add(chunk.toolCallId);
                record.refusedTools.push(chunk.toolCallId);
                return [
                  event,
                  {
                    type: "chunk",
                    messageId: event.messageId,
                    chunk: {
                      type: "tool-output-error",
                      toolCallId: chunk.toolCallId,
                      errorText: "refused: the tool gate is closed",
                    },
                  },
                ];
              }
              admitted.add(chunk.toolCallId);
              return [event];
            }
            if (
              chunk.type === "tool-output-error" ||
              (chunk.type === "tool-output-available" && chunk.preliminary !== true)
            ) {
              if (refused.has(chunk.toolCallId)) return [];
              admitted.delete(chunk.toolCallId);
            }
            return [event];
          };
          let emitted = 0;
          const emit = (...events: ReadonlyArray<AgentEvent>) =>
            Effect.forEach(
              events.flatMap((event) => throughGate(event)),
              (event) =>
                Effect.andThen(
                  Effect.sync(() => emitted++),
                  Queue.offer(queue, event),
                ),
              { discard: true },
            );
          const awaiting = new Map<RequestId, (allowed: boolean) => Effect.Effect<void>>();
          let turnGeneration = 0;

          const findTool = (name: string, gated: boolean): AppTool | undefined => {
            const { appTools: registry, threadId, audience } = openOptions;
            const tools =
              registry === undefined
                ? []
                : gated
                  ? registry.forSession(threadId, audience)
                  : registry.forThread(threadId, audience);
            return tools.find((t) => t.descriptor.name === name);
          };
          const runTool = (name: string, input: unknown, gated: boolean) =>
            Effect.suspend(() => {
              const tool = findTool(name, gated);
              return tool === undefined
                ? runServedTool(openOptions.remoteAppTools, name, input)
                : tool.run(input);
            });
          const callTool = (name: string, input: unknown) => runTool(name, input, false);

          const reconnected = new Set<string>();
          const record: FakeSession = {
            options: openOptions,
            agentSessionId,
            sent: [],
            sentIds: [],
            steered: [],
            steeredInterrupt: [],
            responses: [],
            modes: [],
            sentModes: [],
            models: [],
            switchStartupAccepts: [],
            switchStopPrepared: false,
            connectorCalls: [],
            directories: [],
            interrupts: 0,
            gateCloses: 0,
            refusedTools: [],
            runningAtInterrupt: [],
            backgroundStops: 0,
            taskStops: [],
            closing: false,
            closed: false,
            emit,
            end: (...events) => emit(...events).pipe(Effect.andThen(Queue.end(queue))),
            callTool,
            outwardStarting: (call, toolName, input) => outwardLog.starting(call, toolName, input),
            completeTurn: (text = "done") => {
              const messageId = MessageId.make(`reply-${++replies}-${randomUUID().slice(0, 8)}`);
              return emit(
                {
                  type: "chunk",
                  messageId,
                  chunk: {
                    type: "start",
                    messageId,
                    messageMetadata: { agentMessageIds: [`sdk-${messageId}`] },
                  },
                },
                { type: "chunk", messageId, chunk: { type: "text-start", id: "t" } },
                { type: "chunk", messageId, chunk: { type: "text-delta", id: "t", delta: text } },
                { type: "chunk", messageId, chunk: { type: "text-end", id: "t" } },
                { type: "chunk", messageId, chunk: { type: "finish" } },
                { type: "turnEnd", reason: "completed" },
                { type: "status", status: "idle" },
              );
            },
          };
          sessions.push(record);

          const closeAfter = closeDelay;
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              record.closing = true;
            }).pipe(
              Effect.andThen(closeAfter === undefined ? Effect.void : Effect.sleep(closeAfter)),
              Effect.andThen(
                Effect.sync(() => {
                  record.closed = true;
                  if (openOptions.switchStartup !== undefined)
                    releasedSwitches.add(openOptions.switchStartup);
                }),
              ),
              Effect.andThen(Queue.end(queue)),
            ),
          );
          const autoReport =
            openOptions.permissionMode === "auto" && openOptions.model?.agent !== undefined
              ? autoOpenReports.get(openOptions.model.agent)
              : undefined;
          const confirm = emit(
            { type: "identity", agentSessionId, model: "fake", tools: [], commands },
            { type: "status", status: "idle" },
          );
          if (autoReport !== undefined) {
            yield* emit({ type: "mode", mode: autoReport.mode });
            yield* Effect.promise(() => sleep(autoReport.gapMs)).pipe(
              Effect.andThen(confirm),
              Effect.forkIn(scope),
            );
          } else {
            yield* confirm;
          }

          const callTurn = (name: string, json: string | undefined) => {
            const generation = turnGeneration;
            const finish = (outcome: string) =>
              Effect.suspend(() =>
                generation === turnGeneration
                  ? emit(...replyChunks(`echo: ${name} → ${outcome}`))
                  : Effect.void,
              );
            return Effect.gen(function* () {
              const input = yield* Effect.try((): unknown =>
                json === undefined ? {} : JSON.parse(json),
              ).pipe(Effect.orElseSucceed(() => undefined));
              if (input === undefined) return yield* finish("error: the input isn't JSON");
              yield* runTool(name, input, true).pipe(
                Effect.map((output) => JSON.stringify(output ?? null)),
                Effect.catchTag("AppToolError", (error) =>
                  Effect.succeed(`error: ${error.message}`),
                ),
                Effect.catchCause((cause) => Effect.succeed(`error: ${Cause.pretty(cause)}`)),
                Effect.flatMap(finish),
              );
            }).pipe(Effect.forkIn(scope), Effect.asVoid);
          };

          const said = () => ({
            agent: openOptions.model?.agent ?? "claude",
            model: record.models.at(-1)?.model ?? openOptions.model?.model ?? FAKE_MODELS[0]!.id,
          });
          const echo = (input: UserInput) =>
            Effect.suspend(() => {
              const reply = `echo: ${input.text}`;
              const call = CALL.exec(input.text);
              if (call !== null) return callTurn(call[1]!, call[2]?.trim());
              const cd = /\/cd\s+(\S+)/.exec(input.text)?.[1];
              if (cd !== undefined)
                return emit({ type: "cwd", cwd: cd }, ...replyChunks(reply, said()));
              if (input.text.includes("/tool")) {
                return Effect.forEach(
                  toolTurnSteps(openOptions.cwd, reply),
                  (step) =>
                    emit(...step).pipe(
                      Effect.andThen(Effect.sleep(options.toolStepDelay ?? "600 millis")),
                    ),
                  { discard: true },
                ).pipe(Effect.forkIn(scope), Effect.asVoid);
              }
              const work = WORK.exec(input.text);
              if (work !== null) {
                const generation = turnGeneration;
                return Effect.forEach(
                  workSteps(Number(work[1]), Number(work[2]), Number(work[3])),
                  ({ event, waitMs }) =>
                    Effect.suspend(() =>
                      generation === turnGeneration
                        ? Effect.andThen(emit(event), Effect.sleep(waitMs))
                        : Effect.void,
                    ),
                  { discard: true },
                ).pipe(Effect.forkIn(scope), Effect.asVoid);
              }
              const command = COMMAND.exec(input.text)?.[1];
              if (command !== undefined) {
                return Effect.forEach(
                  commandSteps(Number(command)),
                  (event) => emit(event).pipe(Effect.andThen(Effect.sleep(COMMAND_LINE_GAP))),
                  { discard: true },
                ).pipe(Effect.forkIn(scope), Effect.asVoid);
              }
              const stream = STREAM.exec(input.text)?.[1];
              if (stream !== undefined) {
                const messageId = MessageId.make(`reply-${randomUUID()}`);
                const deltas = streamDeltas(Number(stream));
                const text = deltas.join("");
                return emit(
                  {
                    type: "chunk",
                    messageId,
                    chunk: {
                      type: "start",
                      messageId,
                      messageMetadata: { ...said(), agentMessageIds: [`sdk-${randomUUID()}`] },
                    },
                  },
                  { type: "chunk", messageId, chunk: { type: "text-start", id: "t" } },
                ).pipe(
                  Effect.andThen(
                    Effect.forEach(
                      deltas,
                      (delta) =>
                        emit({
                          type: "chunk",
                          messageId,
                          chunk: { type: "text-delta", id: "t", delta },
                        }).pipe(Effect.andThen(Effect.sleep(STREAM_DELTA_GAP))),
                      { discard: true },
                    ),
                  ),
                  Effect.andThen(
                    emit(
                      { type: "chunk", messageId, chunk: { type: "text-end", id: "t" } },
                      { type: "chunk", messageId, chunk: { type: "finish" } },
                      {
                        type: "usage",
                        tokens: { inputTokens: input.text.length, outputTokens: text.length },
                        costUsd: 0,
                      },
                      { type: "turnEnd", reason: "completed" },
                      { type: "status", status: "idle" },
                    ),
                  ),
                  Effect.forkIn(scope),
                  Effect.asVoid,
                );
              }
              if (!input.text.includes("/approve")) return emit(...replyChunks(reply, said()));
              const requestId = RequestId.make(randomUUID());
              awaiting.set(requestId, (allowed) =>
                emit(...replyChunks(allowed ? reply : "echo: denied", said())),
              );
              return emit(
                {
                  type: "request",
                  request: {
                    kind: "approval",
                    id: requestId,
                    toolName: "Bash",
                    displayName: "Bash",
                    input: {
                      command: /\/approve\{([^}]+)\}/.exec(input.text)?.[1] ?? "echo approved",
                      description: "A fake command",
                    },
                    suggestions: [],
                  },
                },
                { type: "status", status: "awaitingApproval" },
              );
            });

          const session: AgentSession = {
            ...(openOptions.lastHeard?.every((id) => forgotten.has(id)) === true
              ? { behind: true as const }
              : {}),
            prepareForSwitch: Effect.sync(() => {
              record.switchStopPrepared = true;
            }),
            stopForSwitch: Effect.gen(function* () {
              if (switchStopFailure !== undefined)
                return yield* new AgentUnavailable({
                  agent: openOptions.model?.agent ?? "claude",
                  message: switchStopFailure,
                });
              if (switchStopDelay !== undefined) yield* Effect.sleep(switchStopDelay);
              record.closed = true;
              yield* Queue.end(queue);
            }),
            acceptSwitchStartup: (attemptId) =>
              attemptId === openOptions.switchStartup && !record.closed
                ? Effect.sync(() => {
                    record.switchStartupAccepts.push(attemptId);
                  })
                : Effect.fail(
                    new AgentUnavailable({
                      agent: openOptions.model?.agent ?? "claude",
                      message: "stale switch startup",
                    }),
                  ),
            events: Stream.fromQueue(queue),
            eventsEmitted: () => emitted,
            send: (input, sendOptions) =>
              Effect.suspend(() =>
                sendHangs
                  ? Effect.never
                  : Effect.sync(() => {
                      record.sent.push(input);
                      record.sentModes.push(
                        record.modes.at(-1) ??
                          autoReport?.mode ??
                          openOptions.permissionMode ??
                          "default",
                      );
                      record.sentIds.push(sendOptions?.messageId);
                      transcripts.add(agentSessionId);
                    }),
              ).pipe(
                Effect.andThen(
                  sendRefusal?.(input) === true
                    ? emit(
                        ...(refusalEvents ?? [
                          {
                            type: "notice",
                            level: "error",
                            message: "Codex didn't accept the message: refused",
                          },
                          { type: "turnEnd", reason: "error", error: "refused" },
                          { type: "status", status: "idle" },
                        ]),
                      )
                    : emit({ type: "status", status: "running" }).pipe(
                        Effect.andThen(options.reply === "echo" ? echo(input) : Effect.void),
                      ),
                ),
              ),
            steer: (input, steerOptions) =>
              Effect.andThen(
                Effect.suspend(() => steerHold ?? Effect.void),
                Effect.suspend(() =>
                  steerFails
                    ? Effect.die(rejectedSteer(steerFails))
                    : Effect.sync(() => {
                        record.steered.push(input);
                        record.steeredInterrupt.push(steerOptions?.interrupt === true);
                      }),
                ),
              ),
            stopBackgroundTasks: Effect.sync(() => {
              record.backgroundStops++;
              return 1;
            }),
            stopTask: (taskId) =>
              Effect.sync(() => {
                record.taskStops.push(taskId);
                return true;
              }),
            ...(!toolGateSupported
              ? {}
              : {
                  closeToolGate: Effect.sync(() => {
                    record.gateCloses++;
                    gateOpen = false;
                  }),
                }),
            interrupt: Effect.suspend(() => {
              record.interrupts++;
              record.runningAtInterrupt.push([...admitted]);
              awaiting.clear();
              turnGeneration++;
              switch (interruptBehavior) {
                case "complete":
                  return emit(
                    { type: "turnEnd", reason: "interrupted" },
                    { type: "status", status: "idle" },
                  );
                case "hang":
                  return Effect.never;
                case "fail":
                  return Effect.fail(new InterruptHung({ timeoutMs: 0 }));
              }
            }),
            respond: (requestId, answer) =>
              Effect.suspend(() => {
                if (respondFailure !== undefined) {
                  return Effect.fail(new AnswerUndelivered({ message: respondFailure }));
                }
                record.responses.push({ requestId, answer });
                const resume = awaiting.get(requestId);
                if (resume === undefined) return Effect.void;
                awaiting.delete(requestId);
                return emit(
                  { type: "requestResolved", requestId },
                  { type: "status", status: "running" },
                ).pipe(
                  Effect.andThen(resume(answer.kind === "approval" && answer.decision === "allow")),
                );
              }),
            setMode: (mode) =>
              refusedModes.includes(mode)
                ? Effect.fail(new ModeRefused({ mode, message: `${mode} is disabled` }))
                : Effect.sleep(modeDelays.get(mode) ?? 0).pipe(
                    Effect.andThen(Effect.sync(() => void record.modes.push(mode))),
                  ),
            setModel: (model) => Effect.sync(() => void record.models.push(model)),
            needsReopenFor: (model) => model.startsWith("reopen:"),
            connectors: {
              status: mcpRead(
                Effect.sync(() => {
                  const listed = [
                    { name: "github", status: "connected" as const, scope: "user" },
                    ...(openOptions.model?.profileId === undefined
                      ? [
                          {
                            name: "linear",
                            status: "needs-auth" as const,
                            scope: "claudeai",
                            url: "https://mcp.linear.app/mcp",
                            claudeAi: { id: "mcpsrv_linear" },
                          },
                        ]
                      : []),
                    ...[...(options.mcpServers ?? [])].map(([name, mcpScope]) => ({
                      name,
                      status: "connected" as const,
                      scope: mcpScope,
                    })),
                  ];
                  return [
                    ...listed,
                    ...[...reconnected]
                      .filter((name) => !listed.some((server) => server.name === name))
                      .map((name) => ({ name, status: "connected" as const, scope: "user" })),
                  ];
                }).pipe(
                  Effect.tap((connectors) =>
                    Effect.sync(() =>
                      openOptions.onConnectorsSeen?.({ detailed: true, whole: true, connectors }),
                    ),
                  ),
                ),
              ),
              statusOf: (names) =>
                Effect.sync(() => {
                  record.connectorCalls.push(`statusOf:${names.join(",")}`);
                  return names
                    .filter((name) => options.mcpServers?.has(name) === true)
                    .map((name) => ({ name, status: "connected" as const }));
                }),
              reconnect: (name) =>
                Effect.sync(() => {
                  record.connectorCalls.push(`reconnect:${name}`);
                  reconnected.add(name);
                }),
              setEnabled: (name, enabled) =>
                Effect.sync(() => {
                  record.connectorCalls.push(`enable:${name}:${enabled}`);
                  return "applied" as const;
                }),
              authenticate: (name) =>
                Effect.sync(() => {
                  record.connectorCalls.push(`authenticate:${name}`);
                  return { authorizationUrl: `https://idp.example/authorize?server=${name}` };
                }),
              ...(openOptions.model?.profileId === undefined
                ? {}
                : { claudeAiUnavailable: "claude.ai connectors need your Claude sign-in." }),
            },
            addDirectories: (paths) =>
              Effect.sync(() => {
                record.directories.push(paths);
                return true;
              }),
          };
          return session;
        });

      const mcpConfigCalls: Array<string> = [];
      const mcpLists: Array<AgentKind> = [];
      const configReloads: Array<string> = [];
      let mcpConfigFailure: string | undefined;
      const configured = new Map<AgentKind, Map<string, ConfiguredServer>>();
      const signInReaders = new Map<AgentKind, (name: string) => void>();
      const configOf = (agent: AgentKind) => {
        const held = configured.get(agent) ?? new Map<string, ConfiguredServer>();
        configured.set(agent, held);
        return held;
      };
      const writeMcpConfig = (agent: AgentKind, call: string, change: () => void) =>
        Effect.suspend(() => {
          if (mcpConfigFailure !== undefined) {
            return Effect.fail(new AgentUnavailable({ agent, message: mcpConfigFailure }));
          }
          mcpConfigCalls.push(call);
          change();
          return Effect.void;
        });

      const host = (kind: AgentKind): AgentHost => ({
        kind,
        nativeGateReady: Effect.sync(() => nativeGateReady),
        autoReviewReady: Effect.sync(() => autoReviewReady),
        ...(switchCapability === undefined ? {} : { supportsWorkspaceSwitch: switchCapability }),
        checkWorkspaceSwitch: Effect.suspend(() =>
          modelDiscoveryFailure === undefined
            ? Effect.void
            : Effect.fail(
                new AgentUnavailable({
                  agent: kind,
                  reason: "not-logged-in",
                  message: modelDiscoveryFailure,
                }),
              ),
        ),
        switchAttemptReceipt: (id) =>
          Effect.sync(() =>
            releasedSwitches.has(id)
              ? "exited"
              : neverStartedSwitches.has(id)
                ? "notStarted"
                : undefined,
          ),
        switchAttemptReleased: (id) =>
          Effect.sync(() => releasedSwitches.has(id) || neverStartedSwitches.has(id)),
        capabilities: { ...fakeCapabilities(kind), steer: steerSupported },
        open,
        listModels: () =>
          modelDiscoveryFailure === undefined
            ? Effect.succeed([...FAKE_MODELS])
            : Effect.fail(
                new AgentUnavailable({
                  agent: kind,
                  reason: "not-logged-in",
                  message: modelDiscoveryFailure,
                }),
              ),
        deleteSession: ({ agentSessionId }) =>
          Effect.sync(() => void deletedSessions.push(agentSessionId)),
        setSessionArchived: ({ agentSessionId, archived }) =>
          Effect.sync(
            () => void archiveMarks.push(`${archived ? "archive" : "unarchive"}:${agentSessionId}`),
          ),
        reloadConfig: (profileId) =>
          Effect.sync(() => void configReloads.push(`${kind}:${profileId ?? ""}`)),
        ...(kind === "claude"
          ? {}
          : { reloadAllConfig: Effect.sync(() => void configReloads.push(`${kind}:*`)) }),
        mcpConfig: {
          add: ({ scope, name }, config) =>
            writeMcpConfig(kind, `${kind}:add:${scope}:${name}`, () => {
              const description = describeClaudeEntry(claudeServerEntry(config));
              if (description === undefined) return;
              configOf(kind).set(name, {
                name,
                scope,
                ...description,
                ...(description.url === undefined ? {} : { signedIn: false }),
              });
            }),
          remove: ({ scope, name }) =>
            writeMcpConfig(
              kind,
              `${kind}:remove:${scope}:${name}`,
              () => void configOf(kind).delete(name),
            ),
          list: () =>
            Effect.sync(() => void mcpLists.push(kind)).pipe(
              Effect.andThen(
                mcpRead(
                  Effect.suspend(() =>
                    mcpConfigFailure === undefined
                      ? Effect.succeed([...configOf(kind).values()])
                      : Effect.fail(
                          new AgentUnavailable({ agent: kind, message: mcpConfigFailure }),
                        ),
                  ),
                ),
              ),
            ),
          signIn: (name) =>
            Effect.suspend(() => {
              const server = configOf(kind).get(name);
              if (server === undefined) {
                return Effect.fail(
                  new AgentUnavailable({ agent: kind, message: `No MCP server named ${name}.` }),
                );
              }
              mcpConfigCalls.push(`${kind}:signIn:${name}`);
              configOf(kind).set(name, { ...server, signedIn: true });
              signInReaders.get(kind)?.(name);
              return Effect.succeed("started" as const);
            }),
          signedIn: Stream.callback<string>((queue) =>
            Effect.acquireRelease(
              Effect.sync(() => signInReaders.set(kind, (name) => Queue.offerUnsafe(queue, name))),
              () => Effect.sync(() => signInReaders.delete(kind)),
            ),
          ),
        },
      });

      const control: FakeAgentControlShape = {
        sessions,
        deletedSessions,
        archiveMarks,
        mcpConfigCalls,
        mcpLists,
        configReloads,
        setMcpConfigFailure: (message) =>
          Effect.sync(() => {
            mcpConfigFailure = message;
          }),
        setMcpReadDelay: (delay) =>
          Effect.sync(() => {
            mcpReadDelay = delay;
          }),
        latest: (threadId) =>
          Effect.suspend(() => {
            const found = sessions.findLast((s) => s.options.threadId === threadId);
            return found === undefined
              ? Effect.die(`no fake session for thread ${threadId}`)
              : Effect.succeed(found);
          }),
        setInterruptBehavior: (behavior) =>
          Effect.sync(() => {
            interruptBehavior = behavior;
          }),
        setCloseDelay: (delay) =>
          Effect.sync(() => {
            closeDelay = delay;
          }),
        setOpenDelay: (delay) =>
          Effect.sync(() => {
            openDelay = delay;
          }),
        setModeDelay: (mode, delay) =>
          Effect.sync(() => {
            modeDelays.set(mode, delay);
          }),
        setRespondFailure: (message) =>
          Effect.sync(() => {
            respondFailure = message;
          }),
        setRefusedModes: (modes) =>
          Effect.sync(() => {
            refusedModes = modes;
          }),
        setSteerFails: (on) =>
          Effect.sync(() => {
            steerFails = on;
          }),
        setSteerHold: (hold) =>
          Effect.sync(() => {
            steerHold = hold;
          }),
        setSendHangs: (on) =>
          Effect.sync(() => {
            sendHangs = on;
          }),
        setSendRefusal: (refuse, events) =>
          Effect.sync(() => {
            sendRefusal = refuse;
            refusalEvents = events;
          }),
        setToolGate: (supported) =>
          Effect.sync(() => {
            toolGateSupported = supported;
          }),
        setSteerCapability: (supported) =>
          Effect.sync(() => {
            steerSupported = supported;
          }),
        setModelDiscoveryFailure: (message) =>
          Effect.sync(() => {
            modelDiscoveryFailure = message;
          }),
        setNativeGateReady: (ready) =>
          Effect.sync(() => {
            nativeGateReady = ready;
          }),
        commands,
        setAutoReviewReady: (ready) =>
          Effect.sync(() => {
            autoReviewReady = ready;
          }),
        setSwitchCapability: (supported) =>
          Effect.sync(() => {
            switchCapability = supported;
          }),
        setSwitchStopFailure: (message) =>
          Effect.sync(() => {
            switchStopFailure = message;
          }),
        setSwitchStopDelay: (delay) =>
          Effect.sync(() => {
            switchStopDelay = delay;
          }),
        setUnavailable: (message) =>
          Effect.sync(() => {
            unavailable = message;
          }),
        setAutoOpenReport: (agent, mode, gapMs = 0) =>
          Effect.sync(() => {
            if (mode === undefined) autoOpenReports.delete(agent);
            else autoOpenReports.set(agent, { mode, gapMs });
          }),
        setResumeNeedsTranscript: (on, freshFailure) =>
          Effect.sync(() => {
            resumeNeedsTranscript = on;
            freshOpenFailure = freshFailure;
          }),
        forgetTranscript: (sessionId) =>
          Effect.sync(() => {
            transcripts.delete(sessionId);
          }),
        forgetSaid: (messageId) => Effect.sync(() => void forgotten.add(messageId)),
      };

      return Context.make(
        AgentHosts,
        AgentHosts.of({ get: (kind) => Effect.succeed(host(kind)) }),
      ).pipe(Context.add(FakeAgentControl, control));
    }),
  );

/** The scripted fake: sends report `running` and tests drive the rest of the turn. */
export const FakeAgentAdapter: Layer.Layer<AgentHosts | FakeAgentControl> = makeFakeAgentAdapter();

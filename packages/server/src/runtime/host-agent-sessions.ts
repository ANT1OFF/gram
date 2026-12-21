import { randomUUID } from "node:crypto";
import {
  SteerUnconfirmed,
  type AgentConnectors,
  type AgentHost,
  type AgentSession,
  type OpenSessionOptions,
} from "@gram/agents";
import {
  type AgentCapabilities,
  type AgentEvent,
  type AgentKind,
  type ThreadId,
  AgentUnavailable,
  AnswerUndelivered,
  ModeRefused,
  type UserInput,
} from "@gram/contracts";
import { type HostSessionOpened, HostFailed, type HostSessionOpen } from "@gram/contracts/host";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { LocalHostProcess } from "../host/local-process.ts";
import * as Option from "effect/Option";
import { KeptSessions } from "./kept-sessions.ts";
import { REATTACH_WITHIN_MS } from "../host/following-sessions.ts";
import { HOST_MCP_PATH } from "../host/machine-keys.ts";
import { HOST_COPILOT_MISSING } from "../host/session-gates.ts";
import { type AttachmentsOnMachine, carryAttachments } from "../host/carry-attachments.ts";
import type { HostSessionsConnection } from "../host/protocol.ts";
import { openAfterRedial, type StartRetry } from "../host/start-retry.ts";
import { AgentHosts } from "./agent-hosts.ts";
import { InputUndelivered } from "./undelivered.ts";
import { defined } from "../defined.ts";

/** The event a session whose host went ends with. */
export const HOST_STOPPED_ENDED: AgentEvent = {
  type: "ended",
  reason: "This machine's host stopped, and the agent with it.",
};

const RETARGET_RETRY = Schedule.spaced("1 second").pipe(
  Schedule.upTo({ duration: Duration.minutes(10) }),
);

const ACK_EVERY = "250 millis";

const HOST_SESSION_GONE_ENDED: AgentEvent = {
  type: "ended",
  reason: "This machine's host no longer has the session.",
};

/**
 * The event a joined machine's session ends with when the machine came back without it: its host
 * restarted (an update, a reboot, a crash), and the agent with it. The runtime can resume the
 * conversation there (`restartedMachine`).
 */
export const machineRestartedEnded = (machine: string): AgentEvent => ({
  type: "ended",
  reason: `${machine} restarted, and the agent with it.`,
  restartedMachine: machine,
});

/**
 * The event a joined machine's session ends with when the machine came back without it on another
 * disk (`HostSessionsConnection.replaced`): a new machine under the same key, its folders not there
 * until a resume puts them back. Lost, not restarted: the conversation isn't carried on there.
 */
export const machineReplacedEnded = (machine: string): AgentEvent => ({
  type: "ended",
  reason: `${machine} came back on a new disk, without the session, so the agent stopped with it.`,
  lostMachine: machine,
});

/**
 * The event a joined machine's session ends with when the machine was being replaced and came back
 * on the same disk without the session: the conversation carries on there, as after a restart.
 */
export const machineMovedEnded = (machine: string): AgentEvent => ({
  type: "ended",
  reason: `${machine} was replaced, and the agent stopped with it.`,
  restartedMachine: machine,
  moved: true,
});

/**
 * The event a joined machine's session ends with when the machine was being replaced and didn't
 * come back within the time a move is waited for.
 */
export const machineMoveTimedOutEnded = (machine: string, withinMs: number): AgentEvent => ({
  type: "ended",
  reason: `${machine} was being replaced and didn't come back within ${Math.round(
    withinMs / 60_000,
  )} minutes, so the agent stopped with it.`,
  lostMachine: machine,
});

/** The event a joined machine's session ends with when the machine didn't come back in time. */
export const machineAwayEnded = (machine: string): AgentEvent => ({
  type: "ended",
  reason: `${machine} stopped or restarted and didn't come back within ${Math.round(
    REATTACH_WITHIN_MS / 60_000,
  )} minutes, so the agent stopped with it.`,
  lostMachine: machine,
});

const awayEnded = (machine: string, moved: number | undefined): AgentEvent =>
  moved === undefined ? machineAwayEnded(machine) : machineMoveTimedOutEnded(machine, moved);

/**
 * Whether a session can open in the host process. What can't cross as data keeps it in the server:
 * a gateway profile (its keys live here), Codex (its homes and shared servers live here), a
 * workspace switch or a wait for a previous child (their proof is the server's own child), a dream
 * (its file bridge is in-process), and app tools with no MCP endpoint to reach them over.
 */
export const opensOnHost = (agent: AgentKind, options: OpenSessionOptions): boolean =>
  agent === "claude" && options.waitForPreviousSession === undefined && crossesAsData(options);

const crossesAsData = (options: OpenSessionOptions): boolean =>
  options.model?.profileId === undefined &&
  options.switchStartup === undefined &&
  options.audience !== "dream" &&
  options.dreamFilesOnly !== true &&
  options.dreamGuided !== true &&
  (options.appTools === undefined || options.mcp !== undefined);

/**
 * Whether a session can open on a joined machine's host. As `opensOnHost`, and Codex, OpenCode,
 * Grok Build and Antigravity too (OpenCode's `opencode serve` and config, and Grok's and
 * Antigravity's sign-ins, are that machine's own). Codex: its
 * homes there are that machine's own, and so is the app-server a restart waits for, so the wait
 * goes to the host with the open (`HostSessionOpen.waitForPrevious`). And a memory update, as
 * `dreamOpensOnMachine` admits it.
 */
export const opensOnMachine = (agent: AgentKind, options: OpenSessionOptions): boolean =>
  options.audience === "dream" || options.dreamFilesOnly === true || options.dreamGuided === true
    ? dreamOpensOnMachine(agent, options)
    : agent === "codex" || agent === "opencode" || agent === "grok" || agent === "antigravity"
      ? crossesAsData(options)
      : opensOnHost(agent, options);

const dreamOpensOnMachine = (agent: AgentKind, options: OpenSessionOptions): boolean =>
  agent === "claude" &&
  options.audience === "dream" &&
  options.dreamFilesOnly === true &&
  options.dreamGuided !== true &&
  options.confineWrites === true &&
  options.mcp !== undefined &&
  options.model?.profileId === undefined &&
  options.switchStartup === undefined &&
  options.waitForPreviousSession === undefined;

const openRequest = (handle: string, agent: AgentKind, o: OpenSessionOptions): HostSessionOpen =>
  defined({
    handle,
    agent,
    threadId: o.threadId,
    cwd: o.cwd,
    resumeId: o.resumeId,
    fork: o.fork,
    resumeAt: o.resumeAt,
    sessionId: o.sessionId,
    model: o.model,
    permissionMode: o.permissionMode,
    mcp: o.mcp === undefined ? undefined : { url: o.mcp.url, headers: { ...o.mcp.headers } },
    additionalDirectories: o.additionalDirectories,
    audience: o.audience,
    instructions: o.instructions,
    outwardGate: o.outwardGate,
    gateConnectors: o.gateConnectors,
    outwardLog: o.outwardLog,
    confineWrites: o.confineWrites,
    untrustedTree: o.untrustedTree,
    pinCwd: o.pinCwd,
    mcpAllowlist: o.mcpAllowlist,
    mcpDenylist: o.mcpDenylist,
    mcpServer: o.mcpServer === undefined ? undefined : { ...o.mcpServer },
    sharedMcpServers:
      o.sharedMcpServers === undefined
        ? undefined
        : o.sharedMcpServers.map((server) => ({ ...server })),
    mcpNoneWithoutToolSearch: o.mcpNoneWithoutToolSearch,
    noBlockingAsk: o.noBlockingAsk,
    peerMessaging: o.peerMessaging,
    browser: o.browser,
    browserSurfaces: o.browserSurfaces === undefined ? undefined : { ...o.browserSurfaces },
    browserAsk: o.browserAsk,
    personAnswersForms: o.personAnswersForms === true ? (true as const) : undefined,
    codexHome: o.codexHome,
    waitForPrevious: o.waitForPreviousSession === undefined ? undefined : true,
    dreamFilesOnly: o.dreamFilesOnly,
    browserScope:
      o.browserScope === undefined
        ? undefined
        : {
            ...(o.browserScope.sites === undefined ? {} : { sites: [...o.browserScope.sites] }),
            ...(o.browserScope.apps === undefined ? {} : { apps: [...o.browserScope.apps] }),
          },
  });

const undelivered = (error: HostFailed) =>
  Effect.die(
    new InputUndelivered({ message: `The agent's machine didn't take it: ${error.message}` }),
  );

const logFailed = (call: string) => (error: HostFailed) =>
  Effect.logWarning("worker host: a session call didn't reach the agent").pipe(
    Effect.annotateLogs({ call, reason: error.message }),
  );

/**
 * A session of this machine's host kept running after Gram quits, as the app records it, so the
 * Gram that opens next can follow it on from where this one left it.
 */
export interface KeptSession {
  readonly threadId: ThreadId;
  readonly handle: string;
  readonly opened: HostSessionOpened;
  /**
   * The host's last event this Gram handled with the agent at rest (between turns): what it has
   * confirmed. The next Gram replays everything after it, the open turn whole.
   */
  readonly confirmed: number;
}

/** How a session in a kept-running host tells the app's record of it how it stands. */
export interface KeepHooks {
  readonly record: (kept: KeptSession) => void;
  readonly forget: (threadId: ThreadId, handle: string) => void;
  /** True once the app is quitting: its sessions are left running, not closed. */
  readonly detaching: () => boolean;
}

const AT_REST: ReadonlySet<string> = new Set(["idle", "error", "starting"]);

const turnStateAfter = (event: AgentEvent, inTurn: boolean): boolean =>
  event.type === "turnEnd" ? false : event.type === "status" ? !AT_REST.has(event.status) : inTurn;

const openOnHost = (
  host: HostSessionsConnection,
  agent: AgentKind,
  baseCapabilities: AgentCapabilities,
  o: OpenSessionOptions,
  machine?: string,
  carry: (input: UserInput) => Effect.Effect<UserInput> = Effect.succeed,
  keep?: { readonly hooks: KeepHooks; readonly attach?: KeptSession },
) =>
  Effect.gen(function* () {
    const attach = keep?.attach;
    const handle = attach?.handle ?? randomUUID();
    const threadId = o.threadId;
    yield* Effect.addFinalizer(() =>
      keep?.hooks.detaching() === true
        ? Effect.void
        : host.close(handle).pipe(
            Effect.andThen(
              Effect.sync(() => {
                if (threadId !== undefined) keep?.hooks.forget(threadId, handle);
              }),
            ),
          ),
    );
    const opened =
      attach?.opened ??
      (yield* host.open(openRequest(handle, agent, o)).pipe(
        Effect.catchTag("HostFailed", (error) =>
          Effect.fail(
            new AgentUnavailable({
              agent,
              reason: "startup-failed",
              message: error.message,
            }),
          ),
        ),
      ));
    const mcp = o.mcp;
    if (attach !== undefined && mcp !== undefined) {
      const retarget = host.retarget;
      if (retarget === undefined) {
        yield* Effect.logWarning(
          "kept host: its host can't point a session's app tools here; they fail until it reopens",
        );
      } else {
        yield* retarget(handle, mcp).pipe(
          Effect.tapError((error) =>
            Effect.logDebug("kept host: a session's app tools aren't pointed here yet").pipe(
              Effect.annotateLogs({ reason: error.message }),
            ),
          ),
          Effect.retry(RETARGET_RETRY),
          Effect.tap(() => Effect.logInfo("kept host: a session's app tools point here")),
          Effect.catch((error) =>
            Effect.logWarning("kept host: a session's app tools couldn't be pointed here").pipe(
              Effect.annotateLogs({ reason: error.message }),
            ),
          ),
          Effect.forkScoped,
        );
      }
    }
    let confirmed = attach?.confirmed ?? 0;
    const remember = () => {
      if (keep !== undefined && threadId !== undefined)
        keep.hooks.record({ threadId, handle, opened, confirmed });
    };
    remember();
    const onSeen = o.onConnectorsSeen;
    if (onSeen !== undefined) {
      yield* host.connectorsSeen(handle).pipe(
        Stream.runForEach((seen) => Effect.sync(() => onSeen(seen))),
        Effect.forkScoped,
      );
    }
    const over = yield* Deferred.make<void>();
    const whileOpen = (
      call: Effect.Effect<void, HostFailed>,
      ended = new HostFailed({ message: "The session ended." }),
    ) => Effect.raceFirst(call, Deferred.await(over).pipe(Effect.andThen(Effect.fail(ended))));
    let received = attach?.confirmed ?? 0;
    let acked = received;
    let read = 0;
    let inTurn = attach !== undefined;
    let wentAway = false;
    const lateReconnect = host.lateReconnect?.(handle);
    const computeIncident = host.computeIncidentReader?.(handle);
    const atRest: Array<{ readonly local: number; readonly host: number }> = [];
    yield* Effect.suspend(() => {
      const upTo = keep === undefined ? received : confirmed;
      if (upTo <= acked) return Effect.void;
      acked = upTo;
      return host.ack(handle, acked);
    }).pipe(Effect.repeat(Schedule.spaced(ACK_EVERY)), Effect.forkScoped);

    const events: Stream.Stream<AgentEvent> = Stream.suspend(() =>
      host.events(handle, received).pipe(
        Stream.map((next) => {
          received = next.seq;
          if (next.event.type === "machineMoving" && machine !== undefined)
            return { ...next.event, machine };
          read += 1;
          if (keep !== undefined) {
            inTurn = turnStateAfter(next.event, inTurn);
            if (!inTurn) atRest.push({ local: read, host: next.seq });
          }
          return next.event;
        }),
        Stream.catch((error) => {
          const moved = host.moved?.(handle);
          wentAway = machine !== undefined && error._tag !== "NotFound" && moved === undefined;
          return Stream.make(
            machine === undefined
              ? error._tag === "NotFound"
                ? HOST_SESSION_GONE_ENDED
                : HOST_STOPPED_ENDED
              : error._tag === "NotFound"
                ? host.replaced?.(handle) === true
                  ? machineReplacedEnded(machine)
                  : moved !== undefined
                    ? machineMovedEnded(machine)
                    : machineRestartedEnded(machine)
                : awayEnded(machine, moved),
          );
        }),
        Stream.ensuring(Deferred.succeed(over, undefined)),
      ),
    );

    const connectors: AgentConnectors | undefined =
      opened.connectors === undefined
        ? undefined
        : {
            status: host.connectors
              .status(handle)
              .pipe(Effect.catchTag("HostFailed", (e) => Effect.fail(unavailable(agent, e)))),
            reconnect: (name) =>
              host.connectors
                .reconnect(handle, name)
                .pipe(Effect.catchTag("HostFailed", (e) => Effect.fail(unavailable(agent, e)))),
            setEnabled: (name, enabled) =>
              host.connectors
                .setEnabled(handle, name, enabled)
                .pipe(Effect.catchTag("HostFailed", (e) => Effect.fail(unavailable(agent, e)))),
            ...(opened.connectors.authenticate
              ? {
                  authenticate: (name: string) =>
                    host.connectors
                      .authenticate(handle, name)
                      .pipe(
                        Effect.catchTag("HostFailed", (e) => Effect.fail(unavailable(agent, e))),
                      ),
                }
              : {}),
            ...(opened.connectors.allowlist === undefined
              ? {}
              : { allowlist: opened.connectors.allowlist }),
            ...(opened.connectors.denylist === undefined
              ? {}
              : { denylist: opened.connectors.denylist }),
            ...(opened.connectors.claudeAiUnavailable === undefined
              ? {}
              : { claudeAiUnavailable: opened.connectors.claudeAiUnavailable }),
          };

    const effective =
      opened.capabilities ??
      (agent === "antigravity" ? { ...baseCapabilities, steer: false } : baseCapabilities);
    const sessionCapabilities: AgentCapabilities =
      opened.steerInterrupt === true ? effective : { ...effective, steerInterrupt: false };
    const session: AgentSession = {
      ...(machine === undefined ? {} : { joinedSessionHandle: handle }),
      events,
      capabilities: sessionCapabilities,
      ...(computeIncident === undefined ? {} : { computeIncident }),
      ...(lateReconnect === undefined
        ? {}
        : {
            lateReconnect: Effect.suspend(() =>
              wentAway ? lateReconnect : Effect.succeed(undefined),
            ),
          }),
      ...(attach === undefined ? {} : { reattached: true }),
      ...(keep === undefined
        ? {}
        : {
            handled: (count: number) => {
              let moved = false;
              while (atRest[0] !== undefined && atRest[0].local <= count) {
                confirmed = atRest.shift()!.host;
                moved = true;
              }
              if (moved) remember();
            },
          }),
      send: (input, sendOptions) =>
        carry(input).pipe(
          Effect.flatMap((carried) =>
            whileOpen(
              host.send(handle, carried, {
                ...sendOptions,
                deliveryId: sendOptions?.messageId ?? randomUUID(),
              }),
            ),
          ),
          Effect.catch(undelivered),
        ),
      steer: (input, steerOptions) =>
        steerOptions?.interrupt === true && opened.steerInterrupt !== true
          ? Effect.die(new Error("This host doesn't support interrupting a running turn on steer."))
          : agent === "antigravity" &&
              steerOptions?.interrupt !== true &&
              sessionCapabilities.steer !== true
            ? Effect.die(new Error("This host doesn't support mid-turn steering for this session."))
            : carry(input).pipe(
                Effect.flatMap((carried) =>
                  whileOpen(
                    host.steer(handle, carried, {
                      deliveryId: randomUUID(),
                      interrupt: steerOptions?.interrupt === true,
                    }),
                    new HostFailed({ message: "The session ended.", steerUnconfirmed: true }),
                  ),
                ),
                Effect.catch((error) =>
                  error.steerUnconfirmed === true
                    ? Effect.die(new SteerUnconfirmed({ message: error.message }))
                    : undelivered(error),
                ),
              ),
      interrupt: host.interrupt(handle).pipe(Effect.catchTag("HostFailed", logFailed("interrupt"))),
      respond: (requestId, answer) =>
        host
          .respond(handle, requestId, answer)
          .pipe(
            Effect.catchTag("HostFailed", (e) =>
              Effect.fail(new AnswerUndelivered({ message: e.message })),
            ),
          ),
      setMode: (mode) =>
        host
          .setMode(handle, mode)
          .pipe(
            Effect.catchTag("HostFailed", (e) =>
              Effect.fail(new ModeRefused({ mode, message: e.message })),
            ),
          ),
      setModel: (model) => host.setModel(handle, model).pipe(Effect.orDie),
      ...(opened.closeToolGate
        ? {
            closeToolGate: host
              .closeToolGate(handle)
              .pipe(Effect.catch(logFailed("closeToolGate"))),
          }
        : {}),
      ...(opened.stopBackgroundTasks
        ? {
            stopBackgroundTasks: host
              .stopBackgroundTasks(handle)
              .pipe(Effect.catch((e) => Effect.as(logFailed("stopBackgroundTasks")(e), 0))),
          }
        : {}),
      ...(opened.stopTask
        ? {
            stopTask: (taskId: string) =>
              host
                .stopTask(handle, taskId)
                .pipe(Effect.catch((e) => Effect.as(logFailed("stopTask")(e), false))),
          }
        : {}),
      ...(opened.addDirectories
        ? {
            addDirectories: (paths: ReadonlyArray<string>) =>
              host
                .addDirectories(handle, paths)
                .pipe(Effect.catch((e) => Effect.as(logFailed("addDirectories")(e), false))),
          }
        : {}),
      ...(opened.processId && machine === undefined
        ? {
            processId: host
              .processId(handle)
              .pipe(Effect.orElseSucceed((): number | undefined => undefined)),
          }
        : {}),
      ...(connectors === undefined ? {} : { connectors }),
    };
    return session;
  });

const unavailable = (agent: AgentKind, error: HostFailed) =>
  new AgentUnavailable({ agent, message: error.message });

/**
 * `inServer`'s agent with the sessions `opensOnHost` admits opened in the host process while it
 * runs. Everything else (models, past sessions, MCP config, helpers, every other session) stays
 * the server's. What the agent keeps across sessions is dropped on both sides alike. A host that
 * has gone, or goes while a session opens, leaves new sessions to the server.
 */
export const agentHostThroughHost = (
  host: HostSessionsConnection,
  gone: () => boolean,
  inServer: AgentHost,
  keep?: {
    readonly hooks: KeepHooks;
    readonly take: (threadId: ThreadId) => KeptSession | undefined;
  },
): AgentHost => {
  const kind = inServer.kind;
  const invalidateRuntime = inServer.invalidateRuntime;
  const reloadConfig = inServer.reloadConfig;
  const reloadAllConfig = inServer.reloadAllConfig;
  return {
    ...inServer,
    open: (options) =>
      Effect.suspend(() =>
        gone() || !opensOnHost(kind, options) || host.browserPolicy !== true
          ? inServer.open(options)
          : openOnHost(
              host,
              kind,
              inServer.capabilities,
              options,
              undefined,
              undefined,
              keep === undefined
                ? undefined
                : (() => {
                    const attach =
                      options.threadId === undefined ? undefined : keep.take(options.threadId);
                    return attach === undefined
                      ? { hooks: keep.hooks }
                      : { hooks: keep.hooks, attach };
                  })(),
            ).pipe(Effect.catch((error) => (gone() ? inServer.open(options) : Effect.fail(error)))),
      ),
    ...(invalidateRuntime === undefined
      ? {}
      : {
          invalidateRuntime: Effect.andThen(
            invalidateRuntime,
            host.reload(kind, { kind: "runtime" }),
          ),
        }),
    ...(reloadConfig === undefined
      ? {}
      : {
          reloadConfig: (profileId) =>
            Effect.andThen(
              reloadConfig(profileId),
              host.reload(
                kind,
                profileId === undefined ? { kind: "config" } : { kind: "config", profileId },
              ),
            ),
        }),
    ...(reloadAllConfig === undefined
      ? {}
      : {
          reloadAllConfig: Effect.andThen(
            reloadAllConfig,
            host.reload(kind, { kind: "allConfig" }),
          ),
        }),
  };
};

/**
 * `AgentHosts` with Claude's sessions opened in this machine's host process while it runs
 * (`agentHostThroughHost`); the agents as they are when it doesn't.
 */
export const AgentHostsThroughHost: Layer.Layer<AgentHosts, never, AgentHosts | LocalHostProcess> =
  Layer.effect(
    AgentHosts,
    Effect.gen(function* () {
      const inner = yield* AgentHosts;
      const connection = (yield* LocalHostProcess).connection;
      if (connection === undefined) return inner;
      const kept = Option.getOrUndefined(yield* Effect.serviceOption(KeptSessions));
      const keep = kept?.on === true ? { hooks: kept.hooks, take: kept.take } : undefined;
      const wrapped = new WeakMap<AgentHost, AgentHost>();
      return AgentHosts.of({
        get: (kind) =>
          Effect.map(inner.get(kind), (agent) => {
            if (kind !== "claude") return agent;
            const known = wrapped.get(agent);
            if (known !== undefined) return known;
            const through = agentHostThroughHost(connection.sessions, connection.gone, agent, keep);
            wrapped.set(agent, through);
            return through;
          }),
      });
    }),
  );

const isSignInProblem = (error: AgentUnavailable) =>
  error.reason === "not-logged-in" ||
  error.reason === "api-key-auth" ||
  error.reason === "third-party-provider";

/**
 * A session that couldn't start on `machine`, said of that machine: its sign-in problems with the
 * fix to make there, anything else with the machine's name before the agent's own words.
 */
export const onMachineUnavailable = (
  error: AgentUnavailable,
  machine: string,
): AgentUnavailable => {
  const agent =
    error.agent === "claude" ? "Claude Code" : error.agent === "codex" ? "Codex" : error.agent;
  const message = (() => {
    if (error.agent === "codex")
      switch (error.reason) {
        case "not-logged-in":
          return `Codex isn't signed in on ${machine}. Run \`codex login\` there with your ChatGPT account.`;
        case "api-key-auth":
          return `Codex on ${machine} is using API-key auth, and this session needs a ChatGPT login. Run \`codex login\` there.`;
        default:
          return error.message.includes(machine)
            ? error.message
            : `On ${machine}: ${error.message}`;
      }
    switch (error.reason) {
      case "not-logged-in":
        return `${agent} isn't logged in on ${machine}. Run \`claude /login\` there, or choose Sign in under Settings → Machines.`;
      case "api-key-auth":
        return `${agent} on ${machine} is using API-key auth; Gram needs your subscription login. Run \`claude /login\` there.`;
      case "third-party-provider":
        return `${agent} on ${machine} is set up for a third-party API provider; Gram needs your subscription login there.`;
      default:
        return error.message.includes(machine) ? error.message : `On ${machine}: ${error.message}`;
    }
  })();
  return new AgentUnavailable({
    agent: error.agent,
    ...(error.reason === undefined ? {} : { reason: error.reason }),
    message,
  });
};

/**
 * `inServer`'s agent with its sessions opened on another machine's host, for a worker placed
 * there. Nothing opens here instead: a session the host can't run, or one asked for while the
 * machine is offline, is refused, since its folder is on that machine. Models and past sessions
 * stay the server's, as they do for this machine's host process.
 */
export const agentHostOnMachine = (
  host: HostSessionsConnection,
  gone: () => boolean,
  inServer: AgentHost,
  machineName: string,
  origin: () => string | undefined,
  onSignInProblem?: () => void,
  attachments: AttachmentsOnMachine = () => Effect.fail(`${machineName} holds no attachments`),
  carriedFrom?: string,
  unreachable?: () => string | undefined,
  startRetry?: StartRetry,
): AgentHost => {
  const kind = inServer.kind;
  const failedThere = (error: AgentUnavailable) =>
    Effect.gen(function* () {
      yield* Effect.logWarning("machines: an agent couldn't start on a joined machine").pipe(
        Effect.annotateLogs({
          machine: machineName,
          agent: kind,
          reason: error.reason ?? "",
        }),
      );
      if (isSignInProblem(error)) onSignInProblem?.();
      return yield* onMachineUnavailable(error, machineName);
    });
  const overTailnet = (options: OpenSessionOptions): OpenSessionOptions | undefined => {
    if (options.mcp === undefined) return options;
    const at = origin();
    return at === undefined
      ? undefined
      : { ...options, mcp: { ...options.mcp, url: `${at}${HOST_MCP_PATH}` } };
  };
  return {
    ...inServer,
    readAccountScope: (host.accountScope?.(kind) ?? Effect.succeed(undefined)).pipe(
      Effect.mapError((error) =>
        error instanceof AgentUnavailable ? error : unavailable(kind, error),
      ),
    ),
    open: (options) =>
      Effect.suspend(() =>
        kind === "copilot" || gone()
          ? Effect.fail(
              new AgentUnavailable({
                agent: kind,
                reason: "startup-failed",
                message:
                  kind === "copilot"
                    ? HOST_COPILOT_MISSING
                    : `${machineName} is offline; its workers start once it's back.`,
              }),
            )
          : !opensOnMachine(kind, options)
            ? Effect.fail(
                new AgentUnavailable({
                  agent: kind,
                  reason: "startup-failed",
                  message: `This session can't run on ${machineName} yet.`,
                }),
              )
            : Effect.suspend(() => {
                const reaching = overTailnet(options);
                return reaching === undefined
                  ? Effect.fail(
                      new AgentUnavailable({
                        agent: kind,
                        reason: "startup-failed",
                        message:
                          unreachable?.() ??
                          `${machineName} is offline; its workers start once it's back.`,
                      }),
                    )
                  : openAfterRedial(
                      openOnHost(
                        host,
                        kind,
                        inServer.capabilities,
                        reaching,
                        machineName,
                        (input) =>
                          carryAttachments(
                            options.threadId,
                            input,
                            machineName,
                            attachments,
                            undefined,
                            carriedFrom,
                          ),
                      ),
                      startRetry,
                      machineName,
                      options.onMachineWait,
                    ).pipe(Effect.catch(failedThere));
              }),
      ),
  };
};

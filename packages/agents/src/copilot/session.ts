import {
  AgentUnavailable,
  AnswerUndelivered,
  ModeRefused,
  RequestId,
  type AgentEvent,
  type MessageId,
  type PermissionMode,
  type UserInput,
} from "@gram/contracts";
import type {
  CopilotSession,
  ExitPlanModeRequest,
  ExitPlanModeResult,
  MCPServerConfig,
  PermissionHandler,
  PermissionRequest,
  PermissionRequestResult,
  SessionEvent,
  UserInputRequest,
  UserInputResponse,
} from "@microsoft/copilot-sdk";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { randomUUID } from "node:crypto";

import type { AgentSession, OpenSessionOptions } from "../host.ts";
import { interruptNote, senderOf } from "../interruption.ts";
import { sharedServersFor } from "../mcp-lists.ts";
import { gateLevel } from "../outward.ts";
import { makeCopilotMapper } from "./mapper.ts";
import {
  copilotMode,
  modeAfterPlan,
  PLAN_UNANSWERED,
  planOf,
  planResultOf,
  questionOf,
  userInputOf,
} from "./asks.ts";
import { approvalOf, autoAnswer, decisionOf } from "./permissions.ts";
import {
  COPILOT_RUNTIME_TIMING,
  startCopilotRuntime,
  type CopilotRuntimeTiming,
} from "./owned-runtime.ts";
import type { CopilotLaunch } from "./runtime.ts";

/** The name Copilot's built-in GitHub MCP server goes by, which every Gram session leaves out. */
export const GITHUB_MCP_SERVER = "github-mcp-server";

/**
 * Every built-in tool the pinned runtime (1.0.123) offers a session, each decided. Kept tools reach
 * Gram's cards for whatever they touch outside the thread's folders (a shell command, a read, a
 * write, a URL) or touch nothing outside the session (`sql`'s own sandboxed database, the shells
 * Gram already approved, `ask_user`'s question and `exit_plan_mode`'s plan on Gram's cards).
 * Excluded tools run something no card asks about: `lsp` starts a
 * repository's `.github/lsp.json` command, the code searches call api.github.com, the dynamic
 * workflows and sub-agents aren't mapped yet (and sub-agents ran `lsp` too), and `task_complete`
 * ends an autopilot run, which Gram never selects. Plan mode adds `exit_plan_mode` and
 * `task_complete` to the tools a session is offered, from then on.
 */
export const COPILOT_TOOLS = {
  kept: [
    "bash",
    "read_bash",
    "stop_bash",
    "list_bash",
    "view",
    "create",
    "edit",
    "grep",
    "glob",
    "web_fetch",
    "sql",
    "ask_user",
    "exit_plan_mode",
  ],
  excluded: [
    "lsp",
    "lexical_code_search",
    "semantic_code_search",
    "run_dynamic_workflow",
    "dynamic_workflows_manage",
    "task",
    "read_agent",
    "list_agents",
    "write_agent",
    "skill",
    "task_complete",
  ],
} as const;

/** The app-tools server's name in a Copilot session. */
export const COPILOT_APP_TOOLS_SERVER = "gram";

export const COPILOT_SIGN_IN_MESSAGE =
  "GitHub Copilot isn't signed in in Gram. Sign in under Settings → Agents → GitHub Copilot.";

export interface CopilotSessionDeps {
  /** The runtime, home and environment; the working folder is the session's. */
  readonly launch: Omit<CopilotLaunch, "cwd">;
  readonly newMessageId: () => MessageId;
  /** How the runtime is watched and stopped; `COPILOT_RUNTIME_TIMING` by default. */
  readonly timing?: CopilotRuntimeTiming;
  /** The login Gram noted for the sign-in made in Gram: the runtime must be signed in as it. */
  readonly login?: string;
}

/**
 * The MCP servers a session is given: Gram's app tools, the one `mcpServer`, and the shared
 * servers it keeps. Copilot's own config in Gram's home has none, and its GitHub server is off.
 */
export const copilotMcpServers = (options: OpenSessionOptions): Record<string, MCPServerConfig> => {
  const servers: Record<string, MCPServerConfig> = {};
  if (options.mcp !== undefined)
    servers[COPILOT_APP_TOOLS_SERVER] = {
      type: "http",
      url: options.mcp.url,
      headers: { ...options.mcp.headers },
    };
  if (options.mcpServer !== undefined)
    servers[options.mcpServer.name] = { type: "http", url: options.mcpServer.url };
  for (const shared of sharedServersFor(options, [COPILOT_APP_TOOLS_SERVER]))
    servers[shared.name] =
      shared.type === "http"
        ? { type: "http", url: shared.url, headers: { ...shared.headers } }
        : {
            type: "stdio",
            command: shared.command,
            args: [...shared.args],
            env: { ...shared.env },
          };
  return servers;
};

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const SIGNED_IN_IN_GRAM = "user";

const fail = (message: string, reason: AgentUnavailable["reason"] = "startup-failed") =>
  Effect.fail(new AgentUnavailable({ agent: "copilot", reason, message }));

const callWithin = <T>(
  what: string,
  run: () => Promise<T>,
  timeoutMs = COPILOT_RUNTIME_TIMING.callTimeoutMs,
) =>
  Effect.tryPromise({
    try: run,
    catch: (error) =>
      new AgentUnavailable({
        agent: "copilot",
        reason: "startup-failed",
        message: `${what}: ${messageOf(error)}`,
      }),
  }).pipe(
    Effect.timeoutOrElse({
      duration: timeoutMs,
      orElse: () =>
        Effect.fail(
          new AgentUnavailable({
            agent: "copilot",
            reason: "startup-failed",
            message: `${what}: Copilot's runtime didn't answer for ${timeoutMs / 1000} s.`,
          }),
        ),
    }),
  );

const STATUS_WITHOUT_TOOLS = new Set(["disabled", "not_configured", "stopped"]);

const serversBeyond = (
  allowed: ReadonlySet<string>,
  listed: { readonly servers: ReadonlyArray<{ name: string; status: string }> },
) =>
  listed.servers.filter(
    (server) => !allowed.has(server.name) && !STATUS_WITHOUT_TOOLS.has(server.status),
  );

/**
 * Leaves the session only the MCP servers Gram gave it (`allowed`): any other the runtime loaded
 * (its built-in GitHub server, one from a repository's config) is disabled, and the open is
 * refused if one is still live after that.
 */
export const keepOnlyGramServers = (
  session: CopilotSession,
  allowed: ReadonlySet<string>,
  timeoutMs?: number,
) =>
  Effect.gen(function* () {
    const first = yield* callWithin(
      "Copilot didn't list its MCP servers",
      () => session.rpc.mcp.list(),
      timeoutMs,
    );
    for (const server of serversBeyond(allowed, first))
      yield* callWithin(
        `Copilot didn't turn off its ${server.name} server`,
        () => session.rpc.mcp.disable({ serverName: server.name }),
        timeoutMs,
      );
    const after = yield* callWithin(
      "Copilot didn't list its MCP servers",
      () => session.rpc.mcp.list(),
      timeoutMs,
    );
    const left = serversBeyond(allowed, after).map((server) => server.name);
    if (left.length > 0)
      return yield* fail(`Copilot kept MCP servers Gram didn't give it: ${left.join(", ")}.`);
  });

type Waiting =
  | {
      readonly kind: "approval";
      readonly request: PermissionRequest;
      readonly answer: (result: PermissionRequestResult) => void;
    }
  | {
      readonly kind: "question";
      readonly request: UserInputRequest;
      readonly answer: (result: UserInputResponse | undefined) => void;
    }
  | {
      readonly kind: "plan";
      readonly request: ExitPlanModeRequest;
      readonly answer: (result: ExitPlanModeResult) => void;
    };

/**
 * A thread's session on GitHub Copilot: a runtime process of its own (`startCopilotRuntime`),
 * driven through the Copilot SDK, which the session's scope stops. A runtime that crashes or hangs
 * ends the session with its turn failed, rather than leaving it waiting. It opens only on the sign-in made in Gram's Copilot home; one
 * the runtime found anywhere else (a token in the environment, the `gh` login) refuses the open.
 * Every tool request comes to Gram's approval cards, which answer it for the thread's mode and
 * outward gate. The runtime keeps the session; Gram resumes it by id.
 */
export const openCopilotSession = (deps: CopilotSessionDeps, options: OpenSessionOptions) =>
  Effect.gen(function* () {
    if (options.dreamFilesOnly === true || options.confineWrites === true)
      return yield* fail("Copilot can't keep a session's writes, shell and network bounded yet.");
    if (options.model?.profileId !== undefined)
      return yield* fail("Copilot runs on its own sign-in, not a gateway.");
    if (options.resumeAt !== undefined) return yield* fail("Copilot can't rewind a session yet.");
    if (options.untrustedTree === true)
      return yield* fail(
        "Copilot can't open someone else's code yet: it would load the folder's own instructions, skills and agents.",
      );
    const timeoutMs = deps.timing?.callTimeoutMs;
    const call = <T>(what: string, run: () => Promise<T>) => callWithin(what, run, timeoutMs);

    const runtime = yield* startCopilotRuntime(
      { ...deps.launch, cwd: options.cwd },
      deps.timing,
    ).pipe(
      Effect.mapError(
        (error) =>
          new AgentUnavailable({
            agent: "copilot",
            reason: "startup-failed",
            message: error.message,
          }),
      ),
    );
    const client = runtime.client;
    const auth = yield* call("Copilot didn't say how it is signed in", () =>
      client.getAuthStatus(),
    );
    if (!auth.isAuthenticated) return yield* fail(COPILOT_SIGN_IN_MESSAGE, "not-logged-in");
    if (auth.authType !== SIGNED_IN_IN_GRAM)
      return yield* fail(
        "Copilot found a GitHub sign-in Gram didn't make. Gram uses only the Copilot sign-in made in Gram.",
        "third-party-provider",
      );
    if (deps.login !== undefined && auth.login !== deps.login)
      return yield* fail(COPILOT_SIGN_IN_MESSAGE, "not-logged-in");

    const events = yield* Queue.unbounded<AgentEvent, Cause.Done>();
    const emit = (out: ReadonlyArray<AgentEvent>) => {
      for (const event of out) Queue.offerUnsafe(events, event);
    };
    const wanted = options.permissionMode ?? "default";
    let mode: PermissionMode = copilotMode(wanted);
    if (mode !== wanted) emit([{ type: "mode", mode }]);
    const gate = gateLevel(options.outwardGate);
    const roots = [options.cwd, ...(options.additionalDirectories ?? [])];
    const pending = new Map<RequestId, Waiting>();

    const sessionId =
      options.resumeId === undefined
        ? (options.sessionId ?? randomUUID())
        : options.fork === true
          ? (yield* call("Copilot didn't fork the session", () =>
              client.rpc.sessions.fork({ sessionId: options.resumeId ?? "" }),
            )).sessionId
          : options.resumeId;
    const mapper = makeCopilotMapper({ sessionId, newMessageId: deps.newMessageId });

    let turnEnded: (() => void) | undefined;
    const onEvent = (event: SessionEvent) => {
      const out = mapper.event(event);
      emit(out);
      if (out.some((e) => e.type === "turnEnd")) {
        turnEnded?.();
        turnEnded = undefined;
      }
    };

    const onRequest: PermissionHandler = (request) => {
      const own = autoAnswer(request, mode, gate, roots);
      if (own !== undefined) return own;
      return new Promise<PermissionRequestResult>((resolve) => {
        const id = RequestId.make(randomUUID());
        pending.set(id, { kind: "approval", request, answer: resolve });
        emit(mapper.approval(approvalOf(id, request)));
      });
    };

    const onUserInputRequest = (request: UserInputRequest) =>
      new Promise<UserInputResponse>((resolve, reject) => {
        const id = RequestId.make(randomUUID());
        pending.set(id, {
          kind: "question",
          request,
          answer: (result) =>
            result === undefined
              ? reject(new Error("Nobody answered the question."))
              : resolve(result),
        });
        emit(mapper.approval(questionOf(id, request)));
      });

    const onExitPlanModeRequest = (request: ExitPlanModeRequest) =>
      new Promise<ExitPlanModeResult>((resolve) => {
        const id = RequestId.make(randomUUID());
        pending.set(id, { kind: "plan", request, answer: resolve });
        emit(mapper.approval(planOf(id, request)));
      });

    const failTurn = (error: unknown) =>
      onEvent({
        type: "session.error",
        id: randomUUID(),
        parentId: null,
        timestamp: new Date().toISOString(),
        data: { errorType: "send", message: messageOf(error) },
      });

    const withdraw = () => {
      for (const [id, waiting] of pending) {
        pending.delete(id);
        if (waiting.kind === "approval") waiting.answer({ kind: "user-not-available" });
        else if (waiting.kind === "question") waiting.answer(undefined);
        else waiting.answer(PLAN_UNANSWERED);
        emit(mapper.resolved(id));
      }
    };

    const instructions = options.instructions?.trim();
    const servers = copilotMcpServers(options);
    const config = {
      workingDirectory: options.cwd,
      ...(options.model === undefined ? {} : { model: options.model.model }),
      ...(options.model?.variant === undefined
        ? {}
        : { inference: { reasoningEffort: options.model.variant } }),
      ...(instructions === undefined || instructions === ""
        ? {}
        : { systemMessage: { mode: "append" as const, content: instructions } }),
      permissions: { onRequest, mode: "manual" as const },
      interaction: { onUserInputRequest, onExitPlanModeRequest },
      mcp: {
        servers,
        disabledServers: [GITHUB_MCP_SERVER],
        oauthTokenStorage: "in-memory" as const,
      },
      filesystem: { additionalDirectories: [...(options.additionalDirectories ?? [])] },
      hooks: { enableRepositoryHooks: false, enableHostHooks: false },
      tools: { excludedTools: [...COPILOT_TOOLS.excluded] },
      extensions: { enabled: false },
      enableConfigDiscovery: false,
      events: { streaming: true, onEvent },
    };
    const session: CopilotSession = yield* options.resumeId === undefined
      ? call("Couldn't start a Copilot session", () =>
          client.createSession({ ...config, sessionId }),
        )
      : call("Couldn't resume the Copilot session", () => client.resumeSession(sessionId, config));
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        withdraw();
        emit(mapper.exited());
        Queue.endUnsafe(events);
        await session.disconnect().catch(() => undefined);
      }),
    );
    yield* keepOnlyGramServers(session, new Set(Object.keys(servers)), timeoutMs);
    yield* Effect.forkScoped(
      runtime.lost.pipe(
        Effect.catch((lost) =>
          Effect.sync(() => {
            withdraw();
            if (mapper.running()) failTurn(lost);
            emit(mapper.exited());
            emit([{ type: "ended", reason: lost.message }]);
            Queue.endUnsafe(events);
          }),
        ),
      ),
    );

    emit([
      {
        type: "identity",
        agentSessionId: sessionId,
        model: options.model?.model ?? "",
        tools: [],
        commands: [],
      },
    ]);

    const prompt = (input: UserInput, steering: boolean) =>
      session
        .send({
          prompt: input.text,
          ...(steering ? { mode: "immediate" as const } : {}),
          ...(mode === "plan" ? { agentMode: "plan" as const } : {}),
        })
        .then(() => undefined);

    const start = (input: UserInput) => {
      emit(mapper.started());
      void prompt(input, false).catch(failTurn);
    };

    const stopTurn = async () => {
      if (!mapper.running()) return;
      const ended = new Promise<void>((resolve) => {
        turnEnded = resolve;
      });
      withdraw();
      await session.abort();
      await ended;
    };

    const quietly = (what: string, run: () => Promise<void>) =>
      Effect.promise(() =>
        run().catch((error: unknown) => {
          emit([{ type: "notice", level: "error", message: `${what}: ${messageOf(error)}` }]);
        }),
      );

    const agentSession: AgentSession = {
      events: Stream.fromQueue(events),
      send: (input) => Effect.sync(() => start(input)),
      steer: (input, steerOptions) =>
        steerOptions?.interrupt === true
          ? quietly("Copilot didn't stop for the message", async () => {
              await stopTurn();
              start({ ...input, text: `${input.text}\n\n${interruptNote(senderOf(input))}` });
            })
          : mapper.running()
            ? quietly("Copilot didn't take the message", () => prompt(input, true))
            : Effect.sync(() => start(input)),
      interrupt: Effect.promise(() => stopTurn().catch(() => undefined)),
      respond: (requestId, answer) => {
        const waiting = pending.get(requestId);
        if (waiting === undefined)
          return Effect.fail(new AnswerUndelivered({ message: "Copilot isn't asking that now." }));
        if (answer.kind !== waiting.kind)
          return Effect.fail(
            new AnswerUndelivered({
              message: `Copilot asked for ${waiting.kind === "approval" ? "an approval" : `a ${waiting.kind}`}, not a ${answer.kind}.`,
            }),
          );
        const finish = () => {
          pending.delete(requestId);
          emit(mapper.resolved(requestId));
        };
        if (waiting.kind === "approval" && answer.kind === "approval") {
          const decision = decisionOf(waiting.request, answer);
          if (decision === undefined)
            return Effect.fail(
              new AnswerUndelivered({ message: "Copilot offered no option for that answer." }),
            );
          finish();
          waiting.answer(decision);
          return Effect.void;
        }
        if (waiting.kind === "question" && answer.kind === "question") {
          const response = userInputOf(waiting.request, answer);
          if (response === undefined)
            return Effect.fail(
              new AnswerUndelivered({ message: "Copilot's question takes one of its choices." }),
            );
          finish();
          waiting.answer(response);
          return Effect.void;
        }
        if (waiting.kind === "plan" && answer.kind === "plan") {
          const result = planResultOf(waiting.request, answer);
          finish();
          if (result.approved) {
            mode = modeAfterPlan(answer);
            emit([{ type: "mode", mode }]);
          }
          waiting.answer(result);
        }
        return Effect.void;
      },
      setMode: (next) =>
        next === "auto" || next === "dontAsk"
          ? Effect.fail(
              new ModeRefused({ mode: next, message: "Copilot has no such mode in Gram yet." }),
            )
          : Effect.sync(() => {
              mode = next;
              emit([{ type: "mode", mode: next }]);
            }),
      setModel: (next) =>
        quietly("Copilot didn't change model", () =>
          session.setModel(
            next.model,
            next.variant === undefined ? undefined : { reasoningEffort: next.variant },
          ),
        ),
    };
    return agentSession;
  });

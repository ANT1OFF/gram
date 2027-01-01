import {
  type UserInput,
  AgentUnavailable,
  type AgentCapabilities,
  type AgentKind,
  type MessageId,
  type ModelRef,
  type PermissionMode,
  type SlashCommand,
} from "@gram/contracts";
import type * as Effect from "effect/Effect";
import { existsSync } from "node:fs";

import type { AgentConnectors, OpenSessionOptions, OutwardGate } from "../host.ts";
import { AcpError, type AcpConnection, type StartAcpAgent } from "./connection.ts";
import { type AcpLog, type Json, record } from "./json.ts";
import type { AcpMapper } from "./mapper.ts";
import type { Tampering } from "./watch.ts";

/** Where an ACP agent runs, and how it starts; tests stand in `start`. */
export interface AcpHostConfig {
  /** The agent's executable; fails when it isn't installed. */
  readonly binary: Effect.Effect<string, AgentUnavailable>;
  /**
   * The user's login-shell environment, which the CLI runs in; fails when the agent's own home
   * can't be prepared, which refuses only this agent's start.
   */
  readonly env: Effect.Effect<Readonly<Record<string, string | undefined>>, AgentUnavailable>;
  /** Arguments after the agent's own, such as where its config lives. */
  readonly args?: Effect.Effect<ReadonlyArray<string>>;
  /** Starts an agent process; tests stand one in. */
  readonly start: (input: StartAcpAgent) => AcpConnection;
  readonly newMessageId: () => MessageId;
}

/** What an ACP agent's own part of a session starts from, once the session is open. */
export interface AcpOpened {
  readonly connection: AcpConnection;
  readonly sessionId: string;
  /** The answer to `initialize`. */
  readonly initialized: Json;
  /** The answer to `session/new`, `session/resume` or `session/load`. */
  readonly opened: Json;
  readonly options: OpenSessionOptions;
  readonly mode: PermissionMode;
  readonly gate: OutwardGate | undefined;
  readonly mapper: AcpMapper;
  /** A request whose failure fails the session's start with `what`. */
  call(
    what: string,
    method: string,
    params: Record<string, unknown>,
  ): Effect.Effect<unknown, AgentUnavailable>;
}

/** The agent's own controls of an open session. */
export interface AcpControls {
  /** The model the session runs on now. */
  readonly model: string;
  /** Moves the session from `from` into `next`; rejects when the agent won't. */
  setMode(next: PermissionMode, from: PermissionMode): Promise<void>;
  setModel(model: ModelRef): Effect.Effect<void, AgentUnavailable>;
  readonly connectors?: AgentConnectors;
  /** Gives the agent a message mid-turn; absent when it takes one only by stopping the turn. */
  interject?(content: ReadonlyArray<Json>, plain: string): Promise<unknown>;
  /**
   * Whether this open session supports mid-turn steering via concurrent `session/prompt`; overrides
   * `AcpAgentSpec.steerByPrompt` when set.
   */
  readonly steerByPrompt?: boolean;
}

/** How an agent holds one session to running no commands (`OpenSessionOptions.commands`). */
export interface AcpHeld {
  /** The options the session opens with: none that would widen it. */
  readonly options: OpenSessionOptions;
  /** The arguments its agent process starts with, in place of the agent's own. */
  readonly args: ReadonlyArray<string>;
  /** Variables its agent process gets beside its own. */
  readonly env: Readonly<Record<string, string>>;
  /** Given every notification: why the session can't go on, when it says its tools were widened. */
  readonly heard: (method: string, params: Json) => string | undefined;
  /** Waits until the agent has said what it offers: why the session can't open, if it can't. */
  readonly ready: () => Promise<string | undefined>;
  /** The mode the agent itself stays in, whatever mode the thread is in. */
  readonly modeId: string;
  /** Whether a call it asks about in `mode` is refused without a card. */
  readonly refuses: (call: Json, mode: PermissionMode) => boolean;
  /** Whether a call it asks about in `mode` is allowed without a card, the outward gate minded. */
  readonly allows?: (call: Json, mode: PermissionMode, gate: OutwardGate | undefined) => boolean;
  /** What a person or Gram says to it, as it may be given. */
  readonly said: (input: UserInput) => Promise<UserInput>;
  /** Whether a slash command is one its person may run. */
  readonly takes: (command: string) => boolean;
  readonly remove: () => Promise<void>;
}

/**
 * Something an agent did by itself, that no `session/prompt` of Gram's stands for: it began a turn
 * on its own prompt `id`, such as a helper's result coming back to it, or it runs a helper.
 */
export type AcpOwnWork =
  | { readonly kind: "turnStarted"; readonly id: string }
  | { readonly kind: "turnEnded"; readonly id: string; readonly stopReason: string | undefined }
  | { readonly kind: "helperStarted"; readonly id: string; readonly description: string }
  | { readonly kind: "helperEnded"; readonly id: string };

/** One ACP agent as Gram drives it: its names, how it starts, and what it does its own way. */
export interface AcpAgentSpec {
  readonly kind: AgentKind;
  /** The agent's name in what Gram says, such as "Grok Build". */
  readonly name: string;
  readonly capabilities: AgentCapabilities;
  /** The arguments every agent process starts with. */
  readonly args: ReadonlyArray<string>;
  /** What a failed start or session says when the CLI has no usable sign-in. */
  readonly signInMessage: string;
  /** What the agent's errors say when it has no usable sign-in; `SIGN_IN_PATTERN` by default. */
  readonly signInPattern?: RegExp;
  /** What the agent answers when it is asked to resume a session its home doesn't hold. */
  readonly sessionNotFoundPattern?: RegExp;
  /**
   * The connection the session uses, signing in headless where the environment says how, and
   * telling `notice` what the person should know about the sign-in it fell back on, and `waiting`
   * what the agent waits for.
   */
  readonly signIn: (
    connection: AcpConnection,
    env: Readonly<Record<string, string | undefined>>,
    notice: (message: string) => void,
    waiting: (message: string) => void,
  ) => AcpConnection;
  /**
   * Why the agent mustn't run in these folders (the first is its working folder), if it mustn't:
   * checked before each agent process starts and before each turn.
   */
  readonly refuses?: (dirs: ReadonlyArray<string>) => string | undefined;
  /**
   * What changed under a running session in the files that decide what the agent asks about. Looked
   * at before each prompt goes out, before each of the agent's requests is answered, and while it
   * works; anything found stops the session.
   */
  readonly tampered?: (dirs: ReadonlyArray<string>) => Tampering | undefined;
  /**
   * Holds a session to running no commands, given its agent's environment; absent for an agent that
   * can't, which refuses to open one.
   */
  readonly hold?: (
    options: OpenSessionOptions,
    env: Readonly<Record<string, string | undefined>>,
  ) => Effect.Effect<AcpHeld, AgentUnavailable>;
  /** Notifications that carry `session/update`s. */
  readonly updateMethods: ReadonlyArray<string>;
  /** What a notification says the agent does by itself in `sessionId`; absent when it never does. */
  readonly ownWork?: (method: string, params: Json, sessionId: string) => AcpOwnWork | undefined;
  /** Whether a permission request about `call` is one of the session's helper agents'. */
  readonly askedByHelper?: (call: Json, sessionId: string) => boolean;
  readonly commandsOf: (update: Json) => ReadonlyArray<SlashCommand>;
  /**
   * The session's mapper, given the name Gram's app tools server took in it, and where it notes an
   * update it dropped.
   */
  readonly mapper: (
    sessionId: string,
    newMessageId: () => MessageId,
    appToolsServer: string,
    log: AcpLog,
  ) => AcpMapper;
  /** The name Gram's app tools server takes in a session the agent runs. */
  readonly appToolsServer: () => string;
  /**
   * Gram's own answer to a permission request, or `undefined` for a card. `sessionId` is the
   * agent's own id of the session that asks.
   */
  readonly autoAnswer: (
    mode: PermissionMode,
    gate: OutwardGate | undefined,
    call: Json,
    roots: ReadonlyArray<string>,
    appToolsServer: string,
    sessionId: string | undefined,
  ) => "allow" | "deny" | undefined;
  /**
   * What `session/new`, `session/resume` and `session/load` carry beside the folder, the servers and
   * the thread's instructions.
   */
  readonly sessionParams: (options: OpenSessionOptions) => Json;
  /**
   * The thread's instructions the agent's own way, for an agent that doesn't advertise ACP's client
   * system prompt (`sessionCapabilities.systemPrompt`); one that does gets them as its `append`.
   */
  readonly instructionsMeta: (instructions: string) => Json;
  /** A replayed call's name in a past session's transcript. */
  readonly transcriptToolName: (update: Json) => string;
  /** `session/load` answers for any id, so a replay with nothing in it is a session never had. */
  readonly loadAnswersAnyId?: boolean;
  /**
   * Mid-turn steering sends another `session/prompt` on the running session; when the agent takes
   * it, the superseded prompt resolves early while the turn continues on the new prompt.
   */
  readonly steerByPrompt?: boolean;
  /** How long a steer by prompt may go unanswered before it is unconfirmed; `STEER_ANSWER_WITHIN_MS`. */
  readonly steerAnswerWithinMs?: number;
  /**
   * The agent's own mode id Gram puts its session in for the thread's `mode`: what it sends in
   * `session/set_mode`, and what an echo of it (`current_mode_update`) names. `opened` is how the
   * agent answered the session's opening, for one whose modes differ by session.
   */
  readonly modeIdFor: (mode: PermissionMode, gate: OutwardGate | undefined, opened: Json) => string;
  /** How long a correction back to the thread's mode may take; `ACP_LIMITS.modeCorrectionMs`. */
  readonly modeCorrectionMs?: number;
  /** Puts the open session in the thread's mode and model, and reads the agent's own controls. */
  readonly setUp: (opened: AcpOpened) => Effect.Effect<AcpControls, AgentUnavailable>;
}

/** The agent's own message for `error`, without the provider's detail. */
export const baseMessageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const DETAIL_LIMIT = 500;

const detailOf = (error: unknown): string | undefined => {
  if (!(error instanceof AcpError)) return undefined;
  const data = record(error.data);
  const exhausted = data["error_code"] === 429 && data["status"] === "RESOURCE_EXHAUSTED";
  const raw = exhausted
    ? (data["short_error"] ?? data["message"] ?? "RESOURCE_EXHAUSTED (code 429)")
    : typeof error.data === "string"
      ? error.data
      : data["message"];
  if (typeof raw !== "string") return undefined;
  const detail = raw.trim().slice(0, DETAIL_LIMIT);
  return detail === "" || detail === error.message ? undefined : detail;
};

/** What `error` says: the agent's message, then the provider's detail from `error.data`. */
export const messageOf = (error: unknown): string => {
  const detail = detailOf(error);
  return detail === undefined ? baseMessageOf(error) : `${baseMessageOf(error)}: ${detail}`;
};

/** What an agent's error says when it has no usable sign-in. */
export const SIGN_IN_PATTERN = /auth|sign[ -]?in|log ?in|unauthori[sz]ed|credential|token expired/i;

/** Whether `message`, from `spec`'s agent, says it has no usable sign-in. */
export const signInProblem = (spec: AcpAgentSpec, message: string): boolean =>
  (spec.signInPattern ?? SIGN_IN_PATTERN).test(message);

/** A failure of `spec`'s agent, read as a sign-in problem where its own message says so. */
export const acpFailure = (spec: AcpAgentSpec, what: string, error: unknown) => {
  return new AgentUnavailable({
    agent: spec.kind,
    message: signInProblem(spec, baseMessageOf(error))
      ? spec.signInMessage
      : `${what}: ${messageOf(error)}`,
  });
};

/**
 * `acpFailure` for a session of `spec`'s agent that couldn't be resumed in `cwd`: told apart as
 * `session-not-found` where the agent says it doesn't have it, as on a new machine, so the thread
 * goes on in a new session given its recent turns. A missing `cwd` is no such thing: agents name
 * both the same way.
 */
export const resumeFailure = (spec: AcpAgentSpec, what: string, error: unknown, cwd: string) => {
  const failed = acpFailure(spec, what, error);
  return error instanceof AcpError &&
    spec.sessionNotFoundPattern?.test(messageOf(error)) === true &&
    existsSync(cwd)
    ? new AgentUnavailable({
        agent: failed.agent,
        reason: "session-not-found",
        message: failed.message,
      })
    : failed;
};

const CLIENT_INFO = { name: "gram", version: "1" } as const;

/**
 * What a short-lived agent (listing models, sessions or plan usage, reading a past session) starts
 * with: it shows no update, so it advertises nothing beyond the protocol's baseline.
 */
export const INITIALIZE_PARAMS = {
  protocolVersion: 1,
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  clientInfo: CLIENT_INFO,
};

/**
 * What a thread's session starts with: live notices, which Gram only shows (`mapper.ts`), beside
 * the baseline's `plan` checklists. Plan operations (`plan`) stay off, as Gram shows no Markdown
 * plan, so the agent sends its plan as a checklist; nothing here asks the person or changes what
 * Gram allows: elicitation, subagents and compaction stay off, as do the client file system and
 * terminals.
 */
export const SESSION_INITIALIZE_PARAMS = {
  protocolVersion: 1,
  clientCapabilities: {
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
    session: { notices: {} },
  },
  clientInfo: CLIENT_INFO,
};

/**
 * `SESSION_INITIALIZE_PARAMS` with form elicitation on, for a session `formsOffered` says may ask
 * the person forms. URL elicitation stays off.
 */
export const FORMS_INITIALIZE_PARAMS = {
  ...SESSION_INITIALIZE_PARAMS,
  clientCapabilities: {
    ...SESSION_INITIALIZE_PARAMS.clientCapabilities,
    elicitation: { form: {} },
  },
};

/**
 * Whether a session offers its agent forms: only where the agent's are shown as cards
 * (`AgentCapabilities.userQuestions`), the control plane lets only a person answer them
 * (`OpenSessionOptions.personAnswersForms`), and the session may wait on the person
 * (`noBlockingAsk` off). A control plane or host built before forms never sets the second, so its
 * sessions never get one.
 */
export const formsOffered = (
  spec: Pick<AcpAgentSpec, "capabilities">,
  options: Pick<OpenSessionOptions, "personAnswersForms" | "noBlockingAsk">,
): boolean =>
  spec.capabilities.userQuestions &&
  options.personAnswersForms === true &&
  options.noBlockingAsk !== true;

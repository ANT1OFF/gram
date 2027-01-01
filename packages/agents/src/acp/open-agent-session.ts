import { AgentUnavailable } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

import type { OpenSessionOptions } from "../host.ts";
import { type AcpAgentSpec, resumeFailure } from "./agent.ts";
import { type Json, record, text } from "./json.ts";

type Call = (
  what: string,
  method: string,
  params: Record<string, unknown>,
  failureOf?: typeof resumeFailure,
) => Effect.Effect<unknown, AgentUnavailable>;

/** The agent's session a thread runs on, and how the agent answered its opening. */
export interface OpenedAgentSession {
  readonly sessionId: string;
  readonly opened: Json;
}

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

/**
 * Opens the agent's session `options` asks for, with `base` in its params: a new one, the one to
 * resume, or a fork of it. ACP forks only a whole session, so one that went on past `resumeAt`
 * can't be forked there, and says it wasn't found: the thread then starts a new one, told its turns.
 */
export const openAgentSession = (
  spec: Pick<AcpAgentSpec, "kind" | "name" | "capabilities">,
  options: Pick<OpenSessionOptions, "resumeId" | "fork" | "resumeAt" | "forkAtEnd">,
  capabilities: Json,
  base: Record<string, unknown>,
  call: Call,
): Effect.Effect<OpenedAgentSession, AgentUnavailable> =>
  Effect.gen(function* () {
    const { name } = spec;
    const offers = record(capabilities["sessionCapabilities"]);
    const unavailable = (message: string) => new AgentUnavailable({ agent: spec.kind, message });
    const { resumeId } = options;
    if (resumeId === undefined) {
      const opened = record(yield* call(`Couldn't start a ${name} session`, "session/new", base));
      const sessionId = text(opened["sessionId"]);
      if (sessionId === undefined) return yield* unavailable(`${name} didn't name its session.`);
      return { sessionId, opened };
    }
    const params = { ...base, sessionId: resumeId };
    if (options.fork !== true) {
      const method = offers["resume"] === undefined ? "session/load" : "session/resume";
      const what = `Couldn't resume the ${name} session`;
      return {
        sessionId: resumeId,
        opened: record(yield* call(what, method, params, resumeFailure)),
      };
    }
    const whole = options.resumeAt === undefined || options.forkAtEnd === true;
    if (!whole || !spec.capabilities.fork || offers["fork"] === undefined)
      return yield* new AgentUnavailable({
        agent: spec.kind,
        reason: "session-not-found",
        message: whole
          ? `This version of ${name} can't fork a session.`
          : `${name} forks only a whole session, and this one has gone on since.`,
      });
    const what = `Couldn't fork the ${name} session`;
    const opened = record(yield* call(what, "session/fork", params, resumeFailure));
    const sessionId = text(opened["sessionId"]);
    if (sessionId === undefined || sessionId === resumeId)
      return yield* unavailable(`${name} didn't name the forked session.`);
    return { sessionId, opened };
  });

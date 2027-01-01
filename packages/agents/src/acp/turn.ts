import type { AgentEvent, UserInput } from "@gram/contracts";

import { STEER_ANSWER_WITHIN_MS, SteerUnconfirmed } from "../steering.ts";
import { baseMessageOf, messageOf, signInProblem, type AcpAgentSpec } from "./agent.ts";
import { AcpTransportError, type AcpConnection } from "./connection.ts";
import { promptOf } from "./content.ts";
import { type Json, record, text } from "./json.ts";
import type { AcpMapper } from "./mapper.ts";

/** Wiring a session provides to its turns. */
export interface AcpTurnsConfig {
  readonly name: string;
  readonly sessionId: string;
  readonly connection: AcpConnection;
  readonly spec: AcpAgentSpec;
  readonly roots: ReadonlyArray<string>;
  readonly mapper: AcpMapper;
  readonly scrub: (said: string) => string;
  readonly emit: (events: ReadonlyArray<AgentEvent>) => void;
  readonly isClosed: () => boolean;
  /** Gram holds a permission request or form of the agent's unanswered. */
  readonly hasPendingRequests: () => boolean;
  readonly onStart: () => void;
  readonly onEnd: () => void;
  /** What a message becomes before the agent is given it (`AcpHeld.said`). */
  readonly said?: ((input: UserInput) => Promise<UserInput>) | undefined;
  readonly ensureMode: () => Promise<void>;
  /** Why the agent may no longer be given a prompt (`AcpAgentSpec.tampered`). */
  readonly tampered: () => Promise<string | undefined>;
}

/**
 * A session's turns over ACP `session/prompt`, with mid-turn steering by a concurrent prompt.
 *
 * Each logical turn is always in exactly one of these states, and moved on only by the events listed,
 * each heard in wire order (a prompt's answer through `onReply`, activity through `noteActivity`):
 *
 * - starting (`active` undefined): the first prompt is sent → running.
 * - running (`active` unanswered, no `steer`): `active` is answered → ended with its answer; a
 *   steer is sent → steering.
 * - steering (`active` and `steer` unanswered): the steer is answered with a result → delivered
 *   (it ran alongside), running; with the agent's error → refused, running; the transport fails
 *   it → unconfirmed, running. `active` is answered → handing over. Activity is `active`'s.
 * - steering or handing over, the steer unanswered for `steerAnswerWithinMs` → unconfirmed;
 *   running on, or (handing over) ended with `active`'s answer.
 * - handing over (`active` answered, `steer` unanswered): any activity but an update about a tool
 *   shown before, or a result for the steer → delivered, and the steer becomes `active` (running, or ended with that result); an error for
 *   the steer → unconfirmed, ended with `active`'s answer.
 * - ended.
 *
 * That follows `agy acp`: a prompt sent while another runs either takes over (the running prompt is
 * answered at once and the new one carries the turn on) or is refused with an error while the
 * running one goes on. So only an error before the running prompt's answer is a refusal; an error
 * after it, with nothing from the agent between, can't say whether the agent took the steer first.
 *
 * Only a refused steer may be delivered again later. An unconfirmed one is reported, never sent
 * again, so a message never runs twice. One steer is outstanding at a time: the next waits until it
 * is decided, and after a steer that wasn't delivered the turn takes no more, so whatever the
 * caller keeps for later stays in order.
 */
export interface AcpTurns {
  readonly running: () => boolean;
  readonly current: () => Promise<void> | undefined;
  readonly start: (input: UserInput) => Promise<void>;
  /** The agent began a turn on a prompt of its own; one Gram runs is finished first. */
  readonly ownStarted: (id: string) => void;
  readonly ownEnded: (id: string, stopReason: string | undefined) => void;
  /**
   * Sends `input` as a concurrent `session/prompt` into the running turn. Resolves once the agent
   * shows it took it; rejects with `SteerUnconfirmed` when that can't be known, and with any other
   * error when it was not delivered, so the caller may deliver it later.
   */
  readonly steerByPrompt: (input: UserInput) => Promise<void>;
  /**
   * The agent did something in the turn (a message, thought or tool update, or a request of its
   * own). Called synchronously, in wire order with prompt replies. `toolCallId` names the tool an
   * update is about: an update about a tool shown before the running prompt was answered is that
   * prompt's, never proof a steer was taken.
   */
  readonly noteActivity: (toolCallId?: string) => void;
  readonly markCancelled: () => void;
}

type Reply =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly error: unknown };

interface Prompt {
  reply: Reply | undefined;
}

type SteerOutcome =
  | { readonly kind: "delivered" }
  | { readonly kind: "refused"; readonly error: unknown }
  | { readonly kind: "unconfirmed"; readonly error: unknown };

interface Turn {
  readonly agentsOwnPrompt?: string;
  readonly done: Promise<void>;
  readonly resolveDone: () => void;
  active: Prompt | undefined;
  steer: { readonly prompt: Prompt; readonly decide: (outcome: SteerOutcome) => void } | undefined;
  earlierSteersDelivered: Promise<boolean>;
  readonly toolsShown: Set<string>;
  ended: boolean;
}

export const makeAcpTurns = (config: AcpTurnsConfig): AcpTurns => {
  const { name, sessionId, connection, spec, roots, mapper, scrub, emit } = config;
  const said = config.said ?? ((input: UserInput) => Promise.resolve(input));
  let current: Turn | undefined;
  let cancelled = false;
  let ownNext: string | undefined;

  const failure = (error: unknown) =>
    signInProblem(spec, baseMessageOf(error)) ? spec.signInMessage : scrub(messageOf(error));

  const end = (turn: Turn, out: ReadonlyArray<AgentEvent>) => {
    if (turn.ended) return;
    turn.ended = true;
    config.onEnd();
    emit(out);
    if (current === turn) current = undefined;
    turn.resolveDone();
    const next = ownNext;
    ownNext = undefined;
    if (next !== undefined && current === undefined) begin(next);
  };

  const endWith = (turn: Turn, reply: Reply) =>
    end(
      turn,
      reply.ok
        ? mapper.ended(text(record(reply.result)["stopReason"]), undefined, record(reply.result))
        : mapper.ended(undefined, failure(reply.error)),
    );

  const decide = (turn: Turn, outcome: SteerOutcome) => {
    const steer = turn.steer;
    if (steer === undefined) return;
    turn.steer = undefined;
    steer.decide(outcome);
  };

  const handOver = (turn: Turn) => {
    const superseded = turn.active?.reply;
    const next = turn.steer?.prompt;
    if (superseded === undefined || next === undefined) return;
    if (superseded.ok) mapper.recordPromptUsage(record(superseded.result));
    turn.active = next;
    decide(turn, { kind: "delivered" });
  };

  const answered = (turn: Turn, prompt: Prompt, reply: Reply) => {
    if (turn.ended) return;
    const steer = turn.steer;
    if (steer !== undefined && steer.prompt === prompt) {
      const handingOver = turn.active?.reply !== undefined;
      if (reply.ok) {
        if (handingOver) {
          handOver(turn);
          return endWith(turn, reply);
        }
        mapper.recordPromptUsage(record(reply.result));
        return decide(turn, { kind: "delivered" });
      }
      if (handingOver || reply.error instanceof AcpTransportError) {
        decide(turn, { kind: "unconfirmed", error: reply.error });
        const superseded = turn.active?.reply;
        if (superseded !== undefined) endWith(turn, superseded);
        return;
      }
      return decide(turn, { kind: "refused", error: reply.error });
    }
    if (prompt === turn.active && steer === undefined) endWith(turn, reply);
  };

  const unansweredSteer = (turn: Turn, prompt: Prompt) => {
    if (turn.ended || turn.steer?.prompt !== prompt) return;
    decide(turn, { kind: "unconfirmed", error: new Error(`${name} didn't answer it in time`) });
    const superseded = turn.active?.reply;
    if (superseded !== undefined) endWith(turn, superseded);
  };

  const sendPrompt = (turn: Turn, prompt: Prompt, content: ReadonlyArray<Json>) => {
    const settle = (reply: Reply) => {
      if (prompt.reply !== undefined) return;
      prompt.reply = reply;
      answered(turn, prompt, reply);
    };
    connection.request("session/prompt", { sessionId, prompt: content }, settle).then(
      (result) => settle({ ok: true, result }),
      (error: unknown) => settle({ ok: false, error }),
    );
  };

  const begin = (own?: string): Turn => {
    emit(mapper.started(own !== undefined));
    cancelled = false;
    config.onStart();
    const { promise: done, resolve: resolveDone } = Promise.withResolvers<void>();
    const turn: Turn = {
      ...(own === undefined ? {} : { agentsOwnPrompt: own }),
      done,
      resolveDone: () => resolveDone(),
      active: undefined,
      steer: undefined,
      earlierSteersDelivered: Promise.resolve(true),
      toolsShown: new Set(),
      ended: false,
    };
    current = turn;
    return turn;
  };

  const start = (input: UserInput): Promise<void> => {
    if (current?.agentsOwnPrompt !== undefined) end(current, mapper.ended(undefined));
    const turn = begin();
    void said(input)
      .then((given) => promptOf(given))
      .then(async (content) => {
        const refused = spec.refuses?.(roots);
        if (refused !== undefined) return end(turn, mapper.ended(undefined, refused));
        await config.ensureMode();
        const tampered = await config.tampered();
        if (tampered !== undefined) return end(turn, mapper.ended(undefined, tampered));
        if (cancelled) return end(turn, mapper.ended("cancelled"));
        const prompt: Prompt = { reply: undefined };
        turn.active = prompt;
        sendPrompt(turn, prompt, content);
      })
      .catch((error: unknown) => end(turn, mapper.ended(undefined, failure(error))));
    return turn.done;
  };

  const takesSteers = (turn: Turn) =>
    current === turn &&
    !turn.ended &&
    !cancelled &&
    !config.isClosed() &&
    !config.hasPendingRequests() &&
    turn.active !== undefined;

  const steerable = (turn: Turn) =>
    takesSteers(turn) && turn.active?.reply === undefined && turn.steer === undefined;

  const notNow = () => new Error(`${name} has no steerable turn right now`);

  const steerByPrompt = async (input: UserInput): Promise<void> => {
    const turn = current;
    if (turn === undefined || !takesSteers(turn)) throw notNow();
    const refused = spec.refuses?.(roots);
    if (refused !== undefined) throw new Error(refused);
    const ahead = turn.earlierSteersDelivered;
    const { promise: decided, resolve: settle } = Promise.withResolvers<SteerOutcome>();
    turn.earlierSteersDelivered = ahead.then((all) =>
      decided.then((outcome) => all && outcome.kind === "delivered"),
    );
    const content = await said(input)
      .then((given) => promptOf(given))
      .catch((error: unknown) => {
        settle({ kind: "refused", error });
        return undefined;
      });
    if (content !== undefined) {
      const followed = await ahead;
      const tampered = await config.tampered();
      if (!followed) {
        settle({
          kind: "refused",
          error: new Error(`${name} didn't take an earlier message, so this one follows it`),
        });
      } else if (tampered !== undefined) {
        settle({ kind: "refused", error: new Error(tampered) });
      } else if (!steerable(turn)) {
        settle({ kind: "refused", error: notNow() });
      } else {
        const prompt: Prompt = { reply: undefined };
        const unanswered = setTimeout(
          () => unansweredSteer(turn, prompt),
          spec.steerAnswerWithinMs ?? STEER_ANSWER_WITHIN_MS,
        );
        turn.steer = {
          prompt,
          decide: (outcome) => {
            clearTimeout(unanswered);
            settle(outcome);
          },
        };
        sendPrompt(turn, prompt, content);
      }
    }
    const outcome = await decided;
    if (outcome.kind === "delivered") return;
    if (outcome.kind === "refused") throw outcome.error;
    throw new SteerUnconfirmed({
      message: `${name} may or may not have taken the message (${failure(outcome.error)}), so Gram didn't send it again.`,
    });
  };

  return {
    running: () => current !== undefined,
    current: () => current?.done,
    start,
    ownStarted: (id) => {
      if (current === undefined) begin(id);
      else if (current.agentsOwnPrompt !== id) ownNext = id;
    },
    ownEnded: (id, stopReason) => {
      if (ownNext === id) ownNext = undefined;
      if (current?.agentsOwnPrompt === id) end(current, mapper.ended(stopReason));
    },
    steerByPrompt,
    noteActivity: (toolCallId) => {
      const turn = current;
      if (turn === undefined) return;
      const handingOver = turn.steer !== undefined && turn.active?.reply !== undefined;
      if (toolCallId !== undefined) {
        if (handingOver && turn.toolsShown.has(toolCallId)) return;
        turn.toolsShown.add(toolCallId);
      }
      if (handingOver) handOver(turn);
    },
    markCancelled: () => {
      cancelled = true;
    },
  };
};

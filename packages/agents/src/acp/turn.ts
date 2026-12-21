import type { AgentEvent, UserInput } from "@gram/contracts";

import { baseMessageOf, messageOf, signInProblem, type AcpAgentSpec } from "./agent.ts";
import { AcpError, type AcpConnection } from "./connection.ts";
import { promptOf } from "./content.ts";
import { type Json, record, text } from "./json.ts";
import type { AcpMapper } from "./mapper.ts";

/** Wiring a session provides to its turn and mid-turn prompt-handover state machine. */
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
  readonly hasPendingRequests: () => boolean;
  readonly onStart: () => void;
  readonly onEnd: () => void;
  readonly ensureMode: () => Promise<void>;
}

/** A session's logical turn runner, including mid-turn steering via concurrent `session/prompt`. */
export interface AcpTurns {
  readonly running: () => boolean;
  readonly current: () => Promise<void> | undefined;
  readonly start: (input: UserInput) => Promise<void>;
  readonly steerByPrompt: (input: UserInput) => Promise<void>;
  readonly noteActivity: () => void;
  readonly markCancelled: () => void;
}

type PromptOutcome =
  | { readonly ok: true; readonly result: Json }
  | { readonly ok: false; readonly error: unknown };

interface PromptHandle {
  readonly settled: Promise<PromptOutcome>;
  outcome: PromptOutcome | undefined;
  handingOverTo: PromptHandle | undefined;
  superseded: boolean;
  unconfirmedContent: ReadonlyArray<Json> | undefined;
}

interface LogicalTurn {
  readonly done: Promise<void>;
  readonly finish: (out: ReadonlyArray<AgentEvent>) => void;
  active: PromptHandle | undefined;
  ending: boolean;
  handover: Promise<void>;
}

const makePromptHandle = (
  rpc: Promise<unknown>,
  unconfirmedContent?: ReadonlyArray<Json>,
): PromptHandle => {
  const handle: PromptHandle = {
    settled: rpc.then(
      (result): PromptOutcome => {
        const out: PromptOutcome = { ok: true, result: record(result) };
        handle.outcome = out;
        return out;
      },
      (error: unknown): PromptOutcome => {
        const out: PromptOutcome = { ok: false, error };
        handle.outcome = out;
        return out;
      },
    ),
    outcome: undefined,
    handingOverTo: undefined,
    superseded: false,
    unconfirmedContent,
  };
  return handle;
};

const serializeHandover = <T>(logical: LogicalTurn, run: () => Promise<T>): Promise<T> => {
  const next = logical.handover.then(run, run);
  logical.handover = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
};

const PERMANENT_ACP_CODES: ReadonlySet<number> = new Set([-32602, -32000, -32002]);

/**
 * Manages logical turns over ACP `session/prompt`. When an agent steers mid-turn by accepting a
 * concurrent `session/prompt` and resolving the superseded one early, the logical turn stays open
 * across the handover and accumulates partial usage until the final prompt finishes. If the
 * superseded prompt finishes naturally before a concurrent prompt's refusal arrives, the unconfirmed
 * steering prompt is recovered once on the now-idle session.
 */
export const makeAcpTurns = (config: AcpTurnsConfig): AcpTurns => {
  const { name, sessionId, connection, spec, roots, mapper, scrub, emit } = config;
  let turn: LogicalTurn | undefined;
  let cancelled = false;

  const isPermanentError = (error: unknown): boolean =>
    signInProblem(spec, baseMessageOf(error)) ||
    (error instanceof AcpError && PERMANENT_ACP_CODES.has(error.code));

  const finishFrom = (logical: LogicalTurn, outcome: PromptOutcome) => {
    if (outcome.ok) {
      logical.finish(mapper.ended(text(outcome.result["stopReason"]), undefined, outcome.result));
      return;
    }
    logical.finish(
      mapper.ended(
        undefined,
        signInProblem(spec, baseMessageOf(outcome.error))
          ? spec.signInMessage
          : scrub(messageOf(outcome.error)),
      ),
    );
  };

  const watchPrompt = (logical: LogicalTurn, handle: PromptHandle) => {
    void handle.settled.then((outcome) => {
      if (handle.superseded || handle.handingOverTo !== undefined) return;
      if (
        !outcome.ok &&
        handle.unconfirmedContent !== undefined &&
        logical.active === handle &&
        !logical.ending &&
        !cancelled &&
        !config.isClosed() &&
        !isPermanentError(outcome.error)
      ) {
        const content = handle.unconfirmedContent;
        handle.unconfirmedContent = undefined;
        handle.superseded = true;
        const fallback = makePromptHandle(
          connection.request("session/prompt", { sessionId, prompt: content }),
        );
        logical.active = fallback;
        watchPrompt(logical, fallback);
        return;
      }
      handle.unconfirmedContent = undefined;
      finishFrom(logical, outcome);
    });
  };

  const start = (input: UserInput): Promise<void> => {
    emit(mapper.started());
    cancelled = false;
    config.onStart();
    const { promise: done, resolve: resolveDone } = Promise.withResolvers<void>();
    const logical: LogicalTurn = {
      done,
      finish: (out) => {
        if (logical.ending) return;
        logical.ending = true;
        config.onEnd();
        emit(out);
        if (turn === logical) turn = undefined;
        resolveDone();
      },
      active: undefined,
      ending: false,
      handover: Promise.resolve(),
    };
    turn = logical;
    void promptOf(input)
      .then(async (content) => {
        const refused = spec.refuses?.(roots);
        if (refused !== undefined) return logical.finish(mapper.ended(undefined, refused));
        await config.ensureMode();
        if (cancelled) return logical.finish(mapper.ended("cancelled"));
        const handle = makePromptHandle(
          connection.request("session/prompt", { sessionId, prompt: content }),
        );
        logical.active = handle;
        watchPrompt(logical, handle);
      })
      .catch((error: unknown) => {
        logical.finish(
          mapper.ended(
            undefined,
            signInProblem(spec, baseMessageOf(error))
              ? spec.signInMessage
              : scrub(messageOf(error)),
          ),
        );
      });
    return done;
  };

  const steerByPrompt = async (input: UserInput): Promise<void> => {
    const logical = turn;
    if (
      logical === undefined ||
      logical.ending ||
      cancelled ||
      config.isClosed() ||
      config.hasPendingRequests() ||
      logical.active === undefined
    ) {
      throw new Error(`${name} has no steerable turn right now`);
    }
    const refused = spec.refuses?.(roots);
    if (refused !== undefined) throw new Error(refused);
    const content = await promptOf(input);
    await serializeHandover(logical, async () => {
      const prev = logical.active;
      if (
        turn !== logical ||
        logical.ending ||
        cancelled ||
        config.isClosed() ||
        config.hasPendingRequests() ||
        prev === undefined ||
        prev.outcome !== undefined
      ) {
        throw new Error(`${name} has no steerable turn right now`);
      }
      const next = makePromptHandle(
        connection.request("session/prompt", { sessionId, prompt: content }),
        content,
      );
      prev.handingOverTo = next;
      const winner = await Promise.race([
        prev.settled.then((outcome) => ({ which: "prev" as const, outcome })),
        next.settled.then((outcome) => ({ which: "next" as const, outcome })),
      ]);
      if (winner.which === "prev") {
        prev.handingOverTo = undefined;
        if (winner.outcome.ok) {
          if (next.outcome !== undefined && !next.outcome.ok) {
            next.unconfirmedContent = undefined;
            finishFrom(logical, winner.outcome);
            throw next.outcome.error;
          }
          prev.superseded = true;
          prev.unconfirmedContent = undefined;
          mapper.recordPromptUsage(winner.outcome.result);
          logical.active = next;
          if (next.outcome !== undefined) {
            next.unconfirmedContent = undefined;
            finishFrom(logical, next.outcome);
          } else {
            watchPrompt(logical, next);
          }
          return;
        }
        if (config.isClosed() || logical.ending) {
          next.unconfirmedContent = undefined;
          finishFrom(logical, winner.outcome);
          throw winner.outcome.error;
        }
        if (next.outcome !== undefined && !next.outcome.ok) {
          next.unconfirmedContent = undefined;
          finishFrom(logical, winner.outcome);
          throw next.outcome.error;
        }
        prev.superseded = true;
        prev.unconfirmedContent = undefined;
        logical.active = next;
        if (next.outcome !== undefined) {
          next.unconfirmedContent = undefined;
          finishFrom(logical, next.outcome);
        } else {
          watchPrompt(logical, next);
        }
        return;
      }
      prev.handingOverTo = undefined;
      next.unconfirmedContent = undefined;
      if (winner.outcome.ok) {
        mapper.recordPromptUsage(winner.outcome.result);
        if (prev.outcome !== undefined) finishFrom(logical, prev.outcome);
        return;
      }
      if (prev.outcome !== undefined) finishFrom(logical, prev.outcome);
      throw winner.outcome.error;
    });
  };

  return {
    running: () => turn !== undefined,
    current: () => turn?.done,
    start,
    steerByPrompt,
    noteActivity: () => {
      const active = turn?.active;
      if (active !== undefined) active.unconfirmedContent = undefined;
    },
    markCancelled: () => {
      cancelled = true;
    },
  };
};

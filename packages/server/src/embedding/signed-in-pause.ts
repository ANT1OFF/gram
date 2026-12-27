import { fieldsOf, HostId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { KeptWork, StopPrepared } from "../host/stop-prepare.ts";
import { type PauseAnswer, pauseAnswerOf } from "./idle-pause.ts";
import { parseMachineStatus } from "./signed-in-calls.ts";
import { runOf, sameRun } from "./signed-in-fences.ts";
import type { MachineRun, WorkerMachinePortShape } from "./signed-in-port.ts";

/**
 * How long after it is asked a pause may still act there. Later it does nothing, so a pause whose
 * answer was lost is known, by then, to have stopped the machine or never to.
 */
export const PAUSE_ACTS_WITHIN_MS = 60_000;
const PAUSE_CLOCKS_APART_MS = 10_000;

/** What pausing one hosted worker machine from the desktop app reads and changes here. */
export interface RelayedPauseDeps {
  readonly port: Pick<WorkerMachinePortShape, "call">;
  /** Readies the machine to stop (`prepareStop`), not forced. */
  readonly prepare: (id: HostId) => Effect.Effect<StopPrepared, unknown>;
  /** Whether it is readied to stop and nothing here wants it: the pause may go. */
  readonly readied: (id: HostId) => boolean;
  /** Takes the stop back (`cancelStop`): the machine takes work again. */
  readonly takeBack: (id: HostId) => Effect.Effect<void>;
}

/** A hosted worker machine this app is given by a server it is signed in to. */
export interface RelayedMachine {
  readonly id: string;
  readonly name: string;
  readonly via: string;
  readonly account?: string | undefined;
}

const NOT_GIT = / is not a git repository$/;

const safe = (work: KeptWork): boolean =>
  work.pushed || work.caughtUp === true || NOT_GIT.test(work.note?.trim() ?? "");

const refused = (code: string): PauseAnswer => ({ kind: "refused", code });

const answerOf = (status: number, body: unknown): PauseAnswer => {
  const said = fieldsOf(body);
  if (status >= 300 || said.get("paused") === true) return pauseAnswerOf(status, body);
  const code = said.get("code");
  return refused(typeof code === "string" ? code.slice(0, 40) : "not_paused");
};

/**
 * Pauses a hosted worker machine this app holds the wakes of (`idle-pause.ts`). Its provider can't
 * reach the machine's host, so this server readies it first, not forced, as the provider does for
 * a machine of its own: only a machine that says it is idle by every check, with every folder's
 * work kept, is asked paused (`…/pause`), in the run its status named. A provider that says no has
 * the stop taken back, so the machine works on. So has one whose answer was lost, but only once
 * the pause can no longer act and the machine still runs: taken back sooner, it could be stopped
 * with new work in hand.
 */
export const pauseRelayed = (
  deps: RelayedPauseDeps,
  machine: RelayedMachine,
  now: () => number = Date.now,
): Effect.Effect<PauseAnswer> =>
  Effect.gen(function* () {
    const { name, via, account } = machine;
    const id = HostId.make(machine.id);
    const asked = deps.port.call(via, "status", { name }, { account });
    const runningIn = (answered: Effect.Success<typeof asked>): MachineRun | undefined =>
      answered.ok &&
      answered.status === 200 &&
      parseMachineStatus(answered.body).phase === "running"
        ? runOf(answered.body)
        : undefined;
    const status = yield* asked;
    if (!status.ok || status.status !== 200) return { kind: "failed" } as const;
    const run = runningIn(status);
    if (run === undefined) return refused("not_running");
    if (parseMachineStatus(status.body).moveRequested !== undefined) return refused("moving");
    const takeBack = deps.takeBack(id);
    return yield* Effect.gen(function* () {
      const prepared = yield* deps.prepare(id).pipe(Effect.option);
      if (prepared._tag === "None") return { kind: "failed" } as const;
      const { idle, idleChecked, kept, note } = prepared.value;
      if (!idle) return refused("not_idle");
      if (idleChecked !== true || note !== undefined || !kept.every(safe) || !deps.readied(id)) {
        yield* takeBack;
        return refused("not_readied");
      }
      const notAfter = now() + PAUSE_ACTS_WITHIN_MS;
      const paused = yield* deps.port.call(via, "pause", { name, notAfter }, { account, run });
      if (paused.ok && paused.status < 500) {
        const said = answerOf(paused.status, paused.body);
        if (said.kind !== "accepted") yield* takeBack;
        return said;
      }
      yield* Effect.sleep(PAUSE_ACTS_WITHIN_MS + PAUSE_CLOCKS_APART_MS);
      const after = yield* asked;
      const settled = after.ok && after.status === 200;
      if (settled && !sameRun(runningIn(after), run)) return { kind: "accepted" } as const;
      yield* takeBack;
      return { kind: "failed" } as const;
    }).pipe(Effect.onInterrupt(() => takeBack));
  });

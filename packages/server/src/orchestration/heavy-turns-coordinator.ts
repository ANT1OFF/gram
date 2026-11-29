import { type AppToolError, heavyStepsOf, type ThreadId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import type { WorkerMachineResize } from "../embedding/worker-machines.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";
import {
  askTurn,
  dueTurns,
  gaveBack,
  granted,
  GRANTED_MINUTES,
  type HeavyAsk,
  type HeavyHold,
  LARGER_SIZE,
  live,
  type MachineTurns,
  memoryKilled,
  NO_TURNS,
} from "./heavy-turns.ts";
import { MemoryKills } from "./memory-kills.ts";

/** The `noticeKeys` key of the note telling a worker its turn for a heavy step came. */
export const HEAVY_TURN_KEY = "heavy-turn";
const LOOK_FOR_LAPSED_HOLDS_EVERY = "30 seconds";

const time = (epochMs: number) => new Date(epochMs).toISOString().slice(11, 16);

type Answered = WorkerMachineResize & { readonly machine: string };

/** What an ask for room comes to: the machine's answer, or a place in line. */
export type HeavyAnswer =
  | Answered
  | {
      readonly kind: "queued";
      readonly machine: string;
      readonly position: number;
      readonly said: string;
    };

export interface ResizeInput {
  readonly size: string;
  readonly minutes?: number | undefined;
  readonly reason?: string | undefined;
}

export interface HeavyTurnsDeps {
  /** The machine `caller` works on, by name; undefined where it has none of a worker's own. */
  readonly machineOf: (caller: ThreadId) => Effect.Effect<string | undefined>;
  /** What heavy steps do on `caller`'s machine (its workspace's `heavySteps`). */
  readonly charterOf: (
    caller: ThreadId,
  ) => Effect.Effect<Parameters<typeof heavyStepsOf>[0] | undefined>;
  /** Has `caller`'s machine hold `input.size` (or go back, for `default`), as the worker. */
  readonly resize: (caller: ThreadId, input: ResizeInput) => Effect.Effect<Answered, AppToolError>;
  readonly runtimes: Pick<ThreadRuntimesShape, "sendNotice">;
  /** A thread's title, for telling a worker who holds the room it waits for. */
  readonly titleOf: (thread: ThreadId) => Effect.Effect<string | undefined>;
}

const holdOf = (thread: ThreadId, answered: Answered, minutes: number | undefined, now: number) =>
  ({
    thread,
    size: (answered.kind === "resized" ? answered.size : undefined) ?? "",
    until:
      (answered.kind === "resized" ? answered.until : undefined) ??
      now + (minutes ?? GRANTED_MINUTES) * 60_000,
  }) satisfies HeavyHold;

const holds = (answered: Answered) =>
  answered.kind === "resized" && (answered.state === "grown" || answered.state === "waiting");

/**
 * Turns for heavy steps (`heavy-turns.ts`), kept per machine: `request_resources` asks through
 * `ask`, the line is looked at every 30 seconds for holds that ran out, and a memory kill a
 * machine's host reports (`MemoryKills`) lowers the slots there and escalates a worker killed
 * twice while it held the room alone.
 */
export const makeHeavyTurns = (
  deps: HeavyTurnsDeps,
): Effect.Effect<
  {
    readonly ask: (
      caller: ThreadId,
      input: ResizeInput,
    ) => Effect.Effect<HeavyAnswer, AppToolError>;
    readonly memoryKilled: (machine: string, at: number) => Effect.Effect<void>;
    /** The machine's memory kills in the last hour, and when the last was; none: undefined. */
    readonly killsOn: (
      machine: string,
    ) => Effect.Effect<{ readonly lastHour: number; readonly last: number } | undefined>;
  },
  never,
  Scope.Scope
> => {
  const tell = (thread: ThreadId, text: string) =>
    deps.runtimes
      .sendNotice(thread, HEAVY_TURN_KEY, { text, author: "server" }, { steer: true })
      .pipe(
        Effect.asVoid,
        Effect.catch((error) =>
          Effect.logWarning("couldn't tell a worker about its heavy step").pipe(
            Effect.annotateLogs({ threadId: thread, error: String(error) }),
          ),
        ),
      );

  const whoHolds = (holders: ReadonlyArray<HeavyHold>) =>
    Effect.gen(function* () {
      const named: Array<string> = [];
      for (const hold of holders) {
        const title = yield* deps.titleOf(hold.thread);
        named.push(`${title ?? "another worker"} until ${time(hold.until)} UTC`);
      }
      return named.join(", ");
    });

  return Effect.gen(function* () {
    const machines = new Map<string, MachineTurns>();
    const lock = yield* Semaphore.make(1);
    const turnsOf = (machine: string) => machines.get(machine) ?? NO_TURNS;
    const keep = (machine: string, turns: MachineTurns) => {
      if (
        turns.holds.length === 0 &&
        turns.waiting.length === 0 &&
        turns.soloKills.length === 0 &&
        turns.kills.length === 0
      )
        machines.delete(machine);
      else machines.set(machine, turns);
    };

    const promoteUnderLock = (machine: string) =>
      Effect.gen(function* () {
        for (;;) {
          const now = yield* Clock.currentTimeMillis;
          const [next] = dueTurns(turnsOf(machine), now);
          if (next === undefined) return;
          const answered = yield* deps
            .resize(next.thread, { size: next.size, minutes: next.minutes, reason: next.reason })
            .pipe(
              Effect.catch((error) =>
                Effect.succeed<Answered>({ kind: "refused", message: error.message, machine }),
              ),
            );
          if (holds(answered)) {
            const hold = holdOf(next.thread, answered, next.minutes, now);
            keep(machine, granted(turnsOf(machine), hold, now));
            yield* tell(
              next.thread,
              `It is your turn for the heavy step you asked room for on ${machine}` +
                (next.reason === undefined ? "" : ` (${next.reason})`) +
                `: it holds ${hold.size || next.size} for you until ${time(hold.until)} UTC. Run it now, and give the room back with request_resources size "default" when it is done.`,
            );
          } else {
            keep(machine, gaveBack(turnsOf(machine), next.thread, now));
            yield* tell(
              next.thread,
              `It is your turn for the heavy step you asked room for on ${machine}, but the machine couldn't hold ${next.size}: ${answered.kind === "refused" ? answered.message : "it can't hold that size"}. Run it at the size it has, with less in parallel, or ask again.`,
            );
          }
        }
      });

    const ask = (caller: ThreadId, input: ResizeInput) =>
      Effect.gen(function* () {
        const machine = yield* deps.machineOf(caller);
        const wanted = input.size.trim();
        const notAWorkersMachine = machine === undefined;
        if (notAWorkersMachine) return yield* deps.resize(caller, input);
        if (wanted === "default") {
          const answered = yield* deps.resize(caller, input);
          const now = yield* Clock.currentTimeMillis;
          yield* lock.withPermits(1)(
            Effect.andThen(
              Effect.sync(() => keep(machine, gaveBack(turnsOf(machine), caller, now))),
              promoteUnderLock(machine),
            ),
          );
          return answered;
        }
        return yield* lock.withPermits(1)(
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const asked: HeavyAsk = {
              thread: caller,
              size: wanted,
              minutes: input.minutes,
              reason: input.reason,
              at: now,
            };
            const { turns, verdict } = askTurn(turnsOf(machine), asked, now);
            keep(machine, turns);
            if (verdict.kind === "admit") {
              const answered = yield* deps.resize(caller, input);
              keep(
                machine,
                holds(answered)
                  ? granted(turnsOf(machine), holdOf(caller, answered, input.minutes, now), now)
                  : gaveBack(turnsOf(machine), caller, now),
              );
              return answered;
            }
            let notGrown: string | undefined;
            if (heavyStepsOf(yield* deps.charterOf(caller)) === "grow" && wanted !== LARGER_SIZE) {
              const grown = yield* deps
                .resize(caller, { ...input, size: LARGER_SIZE })
                .pipe(
                  Effect.catch((error) =>
                    Effect.succeed<Answered>({ kind: "refused", message: error.message, machine }),
                  ),
                );
              if (holds(grown)) {
                keep(
                  machine,
                  granted(turnsOf(machine), holdOf(caller, grown, input.minutes, now), now),
                );
                return grown;
              }
              notGrown = grown.kind === "refused" ? grown.message : `it can't hold ${LARGER_SIZE}`;
            }
            const holders = yield* whoHolds(verdict.holders);
            return {
              kind: "queued" as const,
              machine,
              position: verdict.position,
              said:
                (notGrown === undefined
                  ? ""
                  : `${machine} couldn't grow to ${LARGER_SIZE} (${notGrown}), so heavy steps take turns. `) +
                `${machine} is shared, and as many heavy steps as it runs at once already hold room on it (${holders}). ` +
                `You are ${verdict.position === 1 ? "next" : `number ${verdict.position}`} in line. Don't start the step now: end your turn or do lighter work, and Gram tells you when it is your turn, with the room held for you. Asking again keeps your place.`,
            };
          }),
        );
      });

    const memoryKilledOn = (machine: string, at: number) =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          const { turns, escalate } = memoryKilled(turnsOf(machine), at);
          keep(machine, turns);
          yield* Effect.logInfo("a machine's memory kill lowers its heavy steps").pipe(
            Effect.annotateLogs({ machine, escalate: escalate ?? "none" }),
          );
          if (escalate === undefined) return;
          const answered = yield* deps
            .resize(escalate, {
              size: LARGER_SIZE,
              minutes: GRANTED_MINUTES,
              reason: "killed for memory twice within an hour while it ran alone",
            })
            .pipe(
              Effect.catch((error) =>
                Effect.succeed<Answered>({ kind: "refused", message: error.message, machine }),
              ),
            );
          const now = yield* Clock.currentTimeMillis;
          if (holds(answered)) {
            const hold = holdOf(escalate, answered, GRANTED_MINUTES, now);
            keep(machine, granted(turnsOf(machine), hold, now));
            yield* tell(
              escalate,
              `Your heavy step on ${machine} was killed for memory twice within an hour while it ran alone there, so it needs more than the machine held. Gram asked for ${LARGER_SIZE} for it: it holds ${hold.size || LARGER_SIZE} until ${time(hold.until)} UTC${answered.kind === "resized" && answered.state === "waiting" ? ", once its node has room" : ""}. Check what the killed step left, then run it again.`,
            );
          } else
            yield* tell(
              escalate,
              `Your heavy step on ${machine} was killed for memory twice within an hour while it ran alone there, so it needs more than the machine holds, and ${machine} can't grow to ${LARGER_SIZE}: ${answered.kind === "refused" ? answered.message : "it can't hold that size"}. Don't run it again as it is: run less of it at once, or tell your orchestrator it needs a larger machine.`,
            );
        }),
      );

    const look = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      for (const [machine, turns] of machines) {
        const standing = live(turns, now);
        if (standing.waiting.length === 0) {
          keep(machine, standing);
          continue;
        }
        yield* lock.withPermits(1)(promoteUnderLock(machine));
      }
    });
    yield* Effect.forkScoped(Effect.repeat(look, Schedule.spaced(LOOK_FOR_LAPSED_HOLDS_EVERY)));
    yield* (yield* MemoryKills).listen(memoryKilledOn);

    const killsOn = (machine: string) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        const { kills } = live(turnsOf(machine), now);
        const last = kills.at(-1);
        return last === undefined ? undefined : { lastHour: kills.length, last };
      });

    return { ask, memoryKilled: memoryKilledOn, killsOn };
  });
};

import { type AppToolError, heavyStepsOf, type ThreadId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type { WorkerMachineResize } from "../embedding/worker-machines.ts";
import { makeKeyedLock } from "../git/keyed-lock.ts";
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
      /** Epoch ms: ask again then if Gram hasn't said it is this worker's turn. */
      readonly askAgainAt: number;
    }
  | {
      readonly kind: "notExtended";
      readonly machine: string;
      readonly said: string;
      /** Epoch ms the hold it has ends at. */
      readonly until: number;
    };

const ASK_AGAIN_AFTER_LAST_HOLD_MS = 2 * 60_000;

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
  /**
   * A wake for a waiting worker that outlives a restart of the server, at `at` (epoch ms), and its
   * cancel: what tells it to ask again if its turn's note never comes. Its id, or undefined.
   */
  readonly fallbackWake: {
    readonly set: (thread: ThreadId, at: number, note: string) => Effect.Effect<string | undefined>;
    readonly cancel: (thread: ThreadId, id: string) => Effect.Effect<void>;
  };
}

/**
 * The turn a worker holds after its ask was answered, whatever the answer: the turn guards the
 * machine's memory, not the resize. It lasts the minutes asked, or the provider's hold if that
 * ends first (a provider can keep a shared machine's size far longer than one worker's step), and
 * counts at the size grown only once the machine holds it.
 */
export const turnOf = (
  thread: ThreadId,
  answered: Answered,
  minutes: number | undefined,
  now: number,
) =>
  ({
    thread,
    size: answered.kind === "resized" && answered.state === "grown" ? (answered.size ?? "") : "",
    until: Math.min(
      now + (minutes ?? GRANTED_MINUTES) * 60_000,
      (answered.kind === "resized" ? answered.until : undefined) ?? Number.POSITIVE_INFINITY,
    ),
  }) satisfies HeavyHold;

const grown = (answered: Answered): boolean =>
  answered.kind === "resized" && answered.state === "grown";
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
    readonly memoryKilled: (
      machine: string,
      at: number,
      busy?: ReadonlyArray<ThreadId>,
    ) => Effect.Effect<void>;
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
      .sendNotice(
        thread,
        HEAVY_TURN_KEY,
        { text, author: "server", wordsFrom: [] },
        { steer: true },
      )
      .pipe(
        Effect.as(true),
        Effect.catchCause((cause) =>
          Effect.logWarning("couldn't tell a worker about its heavy step", cause).pipe(
            Effect.annotateLogs({ threadId: thread }),
            Effect.as(false),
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
    const scope = yield* Effect.scope;
    let looking = false;
    const anyWaiting = () => [...machines.values()].some((turns) => turns.waiting.length > 0);
    const lookWhileWaiting = (look: Effect.Effect<void>) =>
      Effect.suspend(() => {
        if (looking) return Effect.void;
        looking = true;
        return Effect.forkIn(
          Effect.gen(function* () {
            while (anyWaiting()) {
              yield* Effect.sleep(LOOK_FOR_LAPSED_HOLDS_EVERY);
              yield* look.pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("couldn't move a machine's line on", cause),
                ),
              );
            }
          }).pipe(Effect.ensuring(Effect.sync(() => void (looking = false)))),
          scope,
        ).pipe(Effect.asVoid);
      });
    const wakes = new Map<ThreadId, string>();
    const dropWake = (thread: ThreadId) =>
      Effect.suspend(() => {
        const id = wakes.get(thread);
        if (id === undefined) return Effect.void;
        wakes.delete(thread);
        return deps.fallbackWake.cancel(thread, id);
      });
    const locks = makeKeyedLock<string>();
    const underLock =
      (machine: string) =>
      <A, E>(effect: Effect.Effect<A, E>) =>
        locks.withLock(machine, effect);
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
          yield* dropWake(next.thread);
          const answered = yield* deps
            .resize(next.thread, { size: next.size, minutes: next.minutes, reason: next.reason })
            .pipe(
              Effect.catch((error) =>
                Effect.succeed<Answered>({ kind: "refused", message: error.message, machine }),
              ),
            );
          const turn = turnOf(next.thread, answered, next.minutes, now);
          keep(machine, granted(turnsOf(machine), turn, now));
          const told = yield* tell(
            next.thread,
            `It is your turn for the heavy step you asked room for on ${machine}` +
              (next.reason === undefined ? "" : ` (${next.reason})`) +
              (holds(answered)
                ? `: it holds ${next.size} for you, and the turn is yours until ${time(turn.until)} UTC.`
                : `, until ${time(turn.until)} UTC, though the machine couldn't hold ${next.size} (${answered.kind === "refused" ? answered.message : "it can't hold that size"}): run it at the size it has, with less in parallel.`) +
              ` Run it now, and give the room back with request_resources size "default" when it is done.`,
          );
          if (!told) {
            yield* deps.resize(next.thread, { size: "default" }).pipe(Effect.ignore);
            keep(machine, gaveBack(turnsOf(machine), next.thread, now));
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
          const answered = yield* Effect.exit(deps.resize(caller, input));
          const now = yield* Clock.currentTimeMillis;
          yield* underLock(machine)(
            Effect.andThen(
              Effect.andThen(
                dropWake(caller),
                Effect.sync(() => keep(machine, gaveBack(turnsOf(machine), caller, now))),
              ),
              promoteUnderLock(machine),
            ),
          );
          return yield* answered;
        }
        return yield* underLock(machine)(
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const standing = live(turnsOf(machine), now);
            const own = standing.holds.find((hold) => hold.thread === caller);
            if (own !== undefined && standing.waiting.length > 0)
              return {
                kind: "notExtended" as const,
                machine,
                until: own.until,
                said: `Other workers wait for room on ${machine}, so your hold isn't extended: it ends at ${time(own.until)} UTC. Finish the step within it and give the room back with size "default"; ask again after that if you need more.`,
              };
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
              yield* dropWake(caller);
              const answered = yield* deps.resize(caller, input);
              keep(
                machine,
                granted(turnsOf(machine), turnOf(caller, answered, input.minutes, now), now),
              );
              return answered;
            }
            let notGrown: string | undefined;
            const machineGrown = standing.holds.some((hold) => hold.size === LARGER_SIZE);
            if (
              heavyStepsOf(yield* deps.charterOf(caller)) === "grow" &&
              wanted !== LARGER_SIZE &&
              !machineGrown
            ) {
              const larger = yield* deps
                .resize(caller, { ...input, size: LARGER_SIZE })
                .pipe(
                  Effect.catch((error) =>
                    Effect.succeed<Answered>({ kind: "refused", message: error.message, machine }),
                  ),
                );
              if (grown(larger)) {
                yield* dropWake(caller);
                keep(
                  machine,
                  granted(turnsOf(machine), turnOf(caller, larger, input.minutes, now), now),
                );
                return larger;
              }
              notGrown =
                larger.kind === "refused"
                  ? larger.message
                  : larger.kind === "resized" && larger.state === "waiting"
                    ? `its node has no room for ${LARGER_SIZE} yet`
                    : `it can't hold ${LARGER_SIZE}`;
            }
            const holders = yield* whoHolds(verdict.holders);
            const askAgainAt =
              Math.max(now, ...verdict.holders.map((hold) => hold.until)) +
              ASK_AGAIN_AFTER_LAST_HOLD_MS;
            yield* dropWake(caller);
            const wake = yield* deps.fallbackWake.set(
              caller,
              askAgainAt,
              `Your turn for the heavy step on ${machine} should have come by now. Call request_resources again to take it or keep your place.`,
            );
            if (wake !== undefined) wakes.set(caller, wake);
            yield* lookWhileWaiting(look);
            return {
              kind: "queued" as const,
              machine,
              position: verdict.position,
              askAgainAt,
              said:
                (notGrown === undefined
                  ? ""
                  : `${machine} couldn't grow to ${LARGER_SIZE} (${notGrown}), so heavy steps take turns. `) +
                `${machine} is shared, and as many heavy steps as it runs at once already hold room on it (${holders}). ` +
                `You are ${verdict.position === 1 ? "next" : `number ${verdict.position}`} in line. Don't start the step now: end your turn or do lighter work, and Gram tells you when it is your turn, with the room held for you. If it hasn't by ${time(askAgainAt)} UTC, Gram wakes you to ask again; asking again keeps your place.`,
            };
          }),
        );
      });

    const memoryKilledOn = (machine: string, reportedAt: number, busy?: ReadonlyArray<ThreadId>) =>
      underLock(machine)(
        Effect.gen(function* () {
          const at = Math.min(reportedAt, yield* Clock.currentTimeMillis);
          const { turns, escalate } = memoryKilled(turnsOf(machine), at, busy);
          keep(machine, turns);
          yield* Effect.logInfo("a machine's memory kill lowers its heavy steps").pipe(
            Effect.annotateLogs({ machine, escalate: escalate ?? "none" }),
          );
          if (escalate === undefined) return;
          const answered = yield* deps
            .resize(escalate, {
              size: LARGER_SIZE,
              minutes: GRANTED_MINUTES,
              reason:
                "killed for memory twice within an hour with no other worker's command running",
            })
            .pipe(
              Effect.catch((error) =>
                Effect.succeed<Answered>({ kind: "refused", message: error.message, machine }),
              ),
            );
          const now = yield* Clock.currentTimeMillis;
          if (holds(answered)) {
            const hold = turnOf(escalate, answered, GRANTED_MINUTES, now);
            if (grown(answered)) keep(machine, granted(turnsOf(machine), hold, now));
            yield* tell(
              escalate,
              `Your heavy step on ${machine} was killed for memory twice within an hour while no other worker's command ran there, so it needs more than the machine held. Gram asked for ${LARGER_SIZE} for it: it holds ${LARGER_SIZE} until ${time(hold.until)} UTC${answered.kind === "resized" && answered.state === "waiting" ? ", once its node has room" : ""}. Check what the killed step left, then run it again.`,
            );
          } else
            yield* tell(
              escalate,
              `Your heavy step on ${machine} was killed for memory twice within an hour while no other worker's command ran there, so it needs more than the machine holds, and ${machine} can't grow to ${LARGER_SIZE}: ${answered.kind === "refused" ? answered.message : "it can't hold that size"}. Don't run it again as it is: run less of it at once, or tell your orchestrator it needs a larger machine.`,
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
        yield* underLock(machine)(promoteUnderLock(machine));
      }
    });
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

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
  JOB_START_MINUTES,
  JOB_TURN_MINUTES,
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
    }
  | {
      /** On a machine whose size is fixed (`TurnsMachine.fixed`): a turn, and no more memory. */
      readonly kind: "turn";
      readonly machine: string;
      readonly said: string;
      /** Epoch ms the turn ends at; absent once it was given back. */
      readonly until?: number;
    };

/** A machine heavy steps take turns on. */
export interface TurnsMachine {
  readonly name: string;
  /** It keeps the size it has, so an ask there is for a turn alone. */
  readonly fixed: boolean;
}

const jobHoldsIt = (machine: string) =>
  `Your job holds the turn on ${machine}, and gives it back when it ends.`;

/** What `start_job` is told when it asks for a turn for a job. */
export type JobTurn =
  | { readonly kind: "run" }
  | {
      readonly kind: "queued";
      readonly position: number;
      readonly said: string;
      readonly askAgainAt: number;
    }
  | { readonly kind: "refused"; readonly said: string };

/** Turns as `start_job` takes them: one that lasts as long as the job. */
export interface JobTurns {
  /** Takes a turn for `job`, or a place in line. `run` where the machine has no turns. */
  readonly take: (caller: ThreadId, job: string, reason: string) => Effect.Effect<JobTurn>;
  /** The job ended, or never started: its turn goes to the next in line. */
  readonly ended: (caller: ThreadId, job: string) => Effect.Effect<void>;
}

const FIXED_SIZE = "its size is fixed";

const ASK_AGAIN_AFTER_LAST_HOLD_MS = 2 * 60_000;

export interface ResizeInput {
  readonly size: string;
  readonly minutes?: number | undefined;
  readonly reason?: string | undefined;
}

export interface HeavyTurnsDeps {
  /** The hosted machine `caller` works on; undefined where it is on none. */
  readonly machineOf: (caller: ThreadId) => Effect.Effect<TurnsMachine | undefined>;
  /** What heavy steps do on `caller`'s machine (its workspace's `heavySteps`). */
  readonly charterOf: (
    caller: ThreadId,
  ) => Effect.Effect<Parameters<typeof heavyStepsOf>[0] | undefined>;
  /**
   * Has `caller`'s machine hold `input.size` (or go back, for `default`), as the worker. Never
   * asked of a machine whose size is fixed.
   */
  readonly resize: (caller: ThreadId, input: ResizeInput) => Effect.Effect<Answered, AppToolError>;
  readonly runtimes: Pick<ThreadRuntimesShape, "sendNotice">;
  /** The title of a thread that holds the room, where `reader` may be told it. */
  readonly titleOf: (thread: ThreadId, reader: ThreadId) => Effect.Effect<string | undefined>;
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
 * A manual turn lasts at most as long as the provider's hold. A job keeps its turn until it
 * ends or times out, even where the provider caps the resize. Count extra slots only when the
 * machine has grown and can keep that size for the turn.
 */
export const turnOf = (
  thread: ThreadId,
  answered: Answered,
  input: ResizeInput,
  now: number,
  job?: string,
): HeavyHold => {
  const askedUntil = now + (input.minutes ?? GRANTED_MINUTES) * 60_000;
  const heldUntil = (answered.kind === "resized" ? answered.until : undefined) ?? askedUntil;
  const until = job === undefined ? Math.min(askedUntil, heldUntil) : askedUntil;
  return {
    thread,
    requestedSize: input.size,
    ...(job === undefined ? {} : { job }),
    size:
      answered.kind === "resized" && answered.state === "grown" && heldUntil >= until
        ? (answered.size ?? "")
        : "",
    until,
  };
};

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
    readonly jobs: JobTurns;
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

  const whoHolds = (holders: ReadonlyArray<HeavyHold>, reader: ThreadId) =>
    Effect.gen(function* () {
      const named: Array<string> = [];
      for (const hold of holders) {
        const title = yield* deps.titleOf(hold.thread, reader);
        named.push(`${title ?? "another worker"} until ${time(hold.until)} UTC`);
      }
      return named.join(", ");
    });

  const resize = (caller: ThreadId, input: ResizeInput): Effect.Effect<Answered, AppToolError> =>
    Effect.flatMap(deps.machineOf(caller), (machine) =>
      machine?.fixed === true
        ? Effect.succeed({ kind: "refused", message: FIXED_SIZE, machine: machine.name })
        : deps.resize(caller, input),
    );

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
          const input = {
            size: next.size,
            minutes: next.forJob === true ? JOB_START_MINUTES : next.minutes,
            reason: next.reason,
          };
          const answered = yield* resize(next.thread, input).pipe(
            Effect.catch((error) =>
              Effect.succeed<Answered>({ kind: "refused", message: error.message, machine }),
            ),
          );
          const turn = turnOf(next.thread, answered, input, now);
          keep(machine, granted(turnsOf(machine), turn, now));
          const told = yield* tell(
            next.thread,
            `It is your turn for the heavy step you asked room for on ${machine}` +
              (next.reason === undefined ? "" : ` (${next.reason})`) +
              (holds(answered)
                ? `: it holds ${next.size} for you, and the turn is yours until ${time(turn.until)} UTC.`
                : `, until ${time(turn.until)} UTC, though the machine couldn't hold ${next.size} (${answered.kind === "refused" ? answered.message : "it can't hold that size"}): run it at the size it has, with less in parallel.`) +
              (next.forJob === true
                ? " Call start_job with heavy again now: the turn is given back when the job ends."
                : ` Run it now, and give the room back with request_resources size "default" when it is done.`),
          );
          if (!told) {
            yield* resize(next.thread, { size: "default" }).pipe(Effect.ignore);
            keep(machine, gaveBack(turnsOf(machine), next.thread, now));
          }
        }
      });

    const giveBackUnderLock = (caller: ThreadId, machine: string, input: ResizeInput) =>
      Effect.gen(function* () {
        const answered = yield* Effect.exit(resize(caller, input));
        const now = yield* Clock.currentTimeMillis;
        yield* dropWake(caller);
        keep(machine, gaveBack(turnsOf(machine), caller, now));
        yield* promoteUnderLock(machine);
        return answered;
      });
    const holdOf = (machine: string, caller: ThreadId, now: number) =>
      live(turnsOf(machine), now).holds.find((hold) => hold.thread === caller);

    const askOn = (on: TurnsMachine, caller: ThreadId, input: ResizeInput, job?: string) =>
      Effect.gen(function* () {
        const wanted = input.size.trim();
        const { name: machine, fixed } = on;
        return yield* underLock(machine)(
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const standing = live(turnsOf(machine), now);
            const own = standing.holds.find((hold) => hold.thread === caller);
            if (own?.job !== undefined)
              return {
                kind: "notExtended" as const,
                machine,
                until: own.until,
                said: jobHoldsIt(machine),
              };
            if (wanted === "default") {
              const answered = yield* giveBackUnderLock(caller, machine, input);
              if (fixed)
                return {
                  kind: "turn" as const,
                  machine,
                  said: `Your turn on ${machine} is given back.`,
                };
              return yield* answered;
            }
            if (own !== undefined && job === undefined && standing.waiting.length > 0)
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
              forJob: job !== undefined,
            };
            const { turns, verdict } = askTurn(turnsOf(machine), asked, now);
            keep(machine, turns);
            if (verdict.kind === "admit") {
              yield* dropWake(caller);
              const request =
                job !== undefined && own?.requestedSize !== undefined
                  ? { ...input, size: own.requestedSize }
                  : input;
              const answered = yield* resize(caller, request);
              const turn = turnOf(caller, answered, request, now, job);
              keep(machine, granted(turnsOf(machine), turn, now));
              if (fixed)
                return {
                  kind: "turn" as const,
                  machine,
                  until: turn.until,
                  said: `It is your turn for a heavy step on ${machine} until ${time(turn.until)} UTC. The machine keeps the size it has, so run one heavy step at a time, now, and give the turn back with size "default" when it is done.`,
                };
              return answered;
            }
            let notGrown: string | undefined;
            const machineGrown = standing.holds.some((hold) => hold.size === LARGER_SIZE);
            if (
              heavyStepsOf(yield* deps.charterOf(caller)) === "grow" &&
              wanted !== LARGER_SIZE &&
              !fixed &&
              !machineGrown
            ) {
              const growth = { ...input, size: LARGER_SIZE };
              const larger = yield* deps
                .resize(caller, growth)
                .pipe(
                  Effect.catch((error) =>
                    Effect.succeed<Answered>({ kind: "refused", message: error.message, machine }),
                  ),
                );
              if (grown(larger)) {
                yield* dropWake(caller);
                keep(
                  machine,
                  granted(turnsOf(machine), turnOf(caller, larger, growth, now, job), now),
                );
                return larger;
              }
              if (job !== undefined && larger.kind === "resized" && larger.state === "waiting")
                yield* resize(caller, { size: "default" }).pipe(Effect.ignore);
              notGrown =
                larger.kind === "refused"
                  ? larger.message
                  : larger.kind === "resized" && larger.state === "waiting"
                    ? `its node has no room for ${LARGER_SIZE} yet`
                    : `it can't hold ${LARGER_SIZE}`;
            }
            const holders = yield* whoHolds(verdict.holders, caller);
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

    const ask = (caller: ThreadId, input: ResizeInput) =>
      Effect.gen(function* () {
        const on = yield* deps.machineOf(caller);
        return on === undefined
          ? yield* deps.resize(caller, input)
          : yield* askOn(on, caller, input);
      });

    const takeForJob = (
      caller: ThreadId,
      job: string,
      reason: string,
    ): Effect.Effect<JobTurn, AppToolError> =>
      Effect.gen(function* (): Effect.fn.Return<JobTurn, AppToolError> {
        const on = yield* deps.machineOf(caller);
        if (on === undefined) return { kind: "run" };
        const answer = yield* askOn(
          on,
          caller,
          { size: "large", minutes: JOB_TURN_MINUTES, reason },
          job,
        );
        if (answer.kind === "queued") return answer;
        if (answer.kind === "notExtended") return { kind: "refused", said: answer.said };
        return { kind: "run" };
      });

    const jobs: JobTurns = {
      take: (caller, job, reason) =>
        takeForJob(caller, job, reason).pipe(
          Effect.catch((error) =>
            Effect.succeed<JobTurn>({ kind: "refused", said: error.message }),
          ),
        ),
      ended: (caller, job) =>
        Effect.gen(function* () {
          for (const [machine, turns] of machines)
            if (turns.holds.some((hold) => hold.thread === caller && hold.job === job))
              yield* underLock(machine)(
                Effect.gen(function* () {
                  if (holdOf(machine, caller, yield* Clock.currentTimeMillis)?.job === job)
                    yield* giveBackUnderLock(caller, machine, { size: "default" });
                }),
              );
        }),
    };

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
          const before = yield* Clock.currentTimeMillis;
          const current = holdOf(machine, escalate, before);
          const input = {
            size: LARGER_SIZE,
            minutes:
              current?.job === undefined
                ? GRANTED_MINUTES
                : Math.ceil((current.until - before) / 60_000),
            reason: "killed for memory twice within an hour with no other worker's command running",
          };
          const answered = yield* resize(escalate, input).pipe(
            Effect.catch((error) =>
              Effect.succeed<Answered>({ kind: "refused", message: error.message, machine }),
            ),
          );
          const now = yield* Clock.currentTimeMillis;
          if (holds(answered)) {
            const hold = turnOf(escalate, answered, input, now);
            const standing = holdOf(machine, escalate, now);
            const kept =
              standing?.job === undefined
                ? hold
                : { ...standing, size: hold.size || standing.size };
            if (grown(answered)) keep(machine, granted(turnsOf(machine), kept, now));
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

    return { ask, jobs, memoryKilled: memoryKilledOn, killsOn };
  });
};

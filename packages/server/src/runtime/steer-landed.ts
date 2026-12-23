import {
  type AgentSession,
  type CutOffBy,
  isSteerUnconfirmed,
  senderOf,
  STEER_ANSWER_WITHIN_MS,
  SteerUnconfirmed,
} from "@gram/agents";
import type { GramUIMessage, QueuedInput, QueueItemId, UserInput } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import type { ThreadWaitsShape } from "../waits/service.ts";
import type { FeedWriter } from "./feed-writer.ts";
import { storedAhead } from "./restored-cards.ts";
import { locked, type Runtime, type Turn } from "./runtime-state.ts";

const UNANSWERED =
  "The agent didn't answer the message in time; it may still act on it, so Gram didn't send it again.";
const ABANDONED =
  "The message's sender stopped waiting before the agent answered; it may still act on it, so Gram didn't send it again.";
const STOPPED =
  "Gram stopped before the agent answered the message; it may still act on it, so Gram didn't send it again.";

/**
 * Runs `effect` in a fiber the server owns, which outlives its caller. Once the server is closing
 * the fiber may end interrupted without having run.
 */
export type Outlive = <A>(effect: Effect.Effect<A>) => Effect.Effect<Fiber.Fiber<A>>;

const outcomeOf = (
  { threadId, agent }: Pick<Runtime, "threadId" | "agent">,
  steer: Effect.Effect<void>,
): Effect.Effect<boolean | SteerUnconfirmed> =>
  steer.pipe(
    Effect.as(true),
    Effect.catchDefect((defect): Effect.Effect<boolean | SteerUnconfirmed> =>
      isSteerUnconfirmed(defect)
        ? Effect.logWarning("the agent may or may not have taken a steer").pipe(
            Effect.annotateLogs({ threadId, agent }),
            Effect.as(defect),
          )
        : Effect.logWarning("the agent refused a steer").pipe(
            Effect.annotateLogs({
              threadId,
              agent,
              kind: defect instanceof Error ? defect.name : typeof defect,
            }),
            Effect.as(false),
          ),
    ),
  );

/**
 * A steer that didn't land puts the thread's Waiting-on-you note back as it was `before`, and gives
 * back the waits it would have carried.
 */
export const untakenSteer = (
  waits: Pick<ThreadWaitsShape, "uncarried">,
  rt: Runtime,
  before: Runtime["noteHeard"],
) =>
  Effect.suspend(() => {
    const after = rt.noteHeard;
    rt.noteHeard = before;
    const kept = new Set((before?.woke ?? []).map((item) => item.id));
    const lost = (after?.woke ?? []).filter((item) => !kept.has(item.id));
    return waits.uncarried(rt.threadId, lost);
  });

const unlocked = <A, E>(rt: Runtime, effect: Effect.Effect<A, E>) =>
  Effect.acquireUseRelease(
    rt.lock.release(1),
    () => effect,
    () => rt.lock.take(1),
  );

const caughtUp = (rt: Runtime, session: AgentSession) => {
  const emitted = session.eventsEmitted;
  if (emitted === undefined) return true;
  return (rt.eventsHandled?.emitted === emitted ? rt.eventsHandled.count : 0) >= emitted();
};

/** Whether a steer into `session` would wait first (`steerSettled`). */
export const steerWaits = (rt: Runtime, session: AgentSession) =>
  rt.steering !== undefined || !caughtUp(rt, session);

const settled = (rt: Runtime, session: AgentSession): Effect.Effect<void> =>
  Effect.suspend(() => {
    const gate = rt.steering;
    if (gate !== undefined)
      return unlocked(rt, Deferred.await(gate)).pipe(Effect.andThen(settled(rt, session)));
    if (rt.session !== session || caughtUp(rt, session)) return Effect.void;
    const wake = (rt.eventsWake ??= Deferred.makeUnsafe<void>());
    return unlocked(rt, Deferred.await(wake)).pipe(Effect.andThen(settled(rt, session)));
  });

/**
 * Waits, the thread's lock let go, until no steer waits on its agent and every event `session` put
 * out so far is handled, so steers go one at a time and land after what the agent said before
 * them; says whether `still` holds after. Holds the lock.
 */
export const steerSettled = (
  rt: Runtime,
  session: AgentSession,
  still: () => boolean,
): Effect.Effect<boolean> => settled(rt, session).pipe(Effect.map(still));

/**
 * The event loop handled `count` of `session`'s events, which it tells the session too, or (no
 * `count`) the session ended.
 */
export const noteEventsHandled = (rt: Runtime, session?: AgentSession, count?: number) =>
  Effect.suspend(() => {
    if (count !== undefined && count > 0) session?.handled?.(count);
    const emitted = session?.eventsEmitted;
    if (emitted !== undefined && count !== undefined) rt.eventsHandled = { emitted, count };
    const wake = rt.eventsWake;
    rt.eventsWake = undefined;
    return wake === undefined ? Effect.void : Deferred.succeed(wake, undefined);
  });

/**
 * How long the runtime waits on a sent steer's answer: the agent's own bound, with time for a
 * host's answer to come back.
 */
export const STEER_WAIT = Duration.millis(STEER_ANSWER_WITHIN_MS + 30_000);

/**
 * Runs a session's `steer` with the thread's lock let go, so the agent's own tools and a stop can
 * take it meanwhile, and says whether it landed: `true` taken; `false` refused, so the caller may
 * deliver it later; `SteerUnconfirmed` when the agent may or may not have it, so the caller must
 * never send it again. That includes a steer unanswered within `STEER_WAIT`, and one whose caller
 * stopped waiting: the caller returns and the thread is free, and the steer is never sent again.
 * `steer` starts in `outlive`, a fiber its caller doesn't own, so once this begins the steer goes
 * out even when its caller stops waiting. A steer whose fiber ended without starting it, as the
 * server closed, is `false` whether or not its caller still waits: nothing was sent. `rt.steering` holds the next steer and the agent's
 * events that came after it (`lockedAfterSteer`) until it is decided; `untaken` runs, holding the
 * lock, for a steer that didn't land. Holds the lock, after `steerSettled`.
 */
export const steerLanded = (
  rt: Runtime,
  steer: Effect.Effect<void>,
  untaken: Effect.Effect<void>,
  outlive: Outlive,
): Effect.Effect<boolean | SteerUnconfirmed> =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    rt.steering = gate;
    const sent = { started: false };
    const steering = yield* outlive(
      Effect.suspend(() => {
        sent.started = true;
        return outcomeOf(rt, steer);
      }).pipe(
        Effect.timeoutOrElse({
          duration: STEER_WAIT,
          orElse: () => Effect.succeed(new SteerUnconfirmed({ message: UNANSWERED })),
        }),
      ),
    );
    const answered = Fiber.await(steering).pipe(
      Effect.map((exit) =>
        Exit.isSuccess(exit) ? exit.value : new SteerUnconfirmed({ message: STOPPED }),
      ),
      Effect.interruptible,
      Effect.exit,
      Effect.flatMap((exit) =>
        !sent.started && steering.pollUnsafe() !== undefined
          ? Effect.logWarning("a steer didn't start: the server is closing").pipe(
              Effect.annotateLogs({ threadId: rt.threadId }),
              Effect.as(false),
            )
          : Effect.succeed(
              Exit.isSuccess(exit) ? exit.value : new SteerUnconfirmed({ message: ABANDONED }),
            ),
      ),
    );
    return yield* unlocked(rt, answered).pipe(
      Effect.ensuring(
        Effect.suspend(() => {
          rt.steering = undefined;
          return Deferred.succeed(gate, undefined);
        }),
      ),
    );
  }).pipe(
    Effect.tap((taken) => (taken === true ? Effect.void : untaken)),
    Effect.uninterruptible,
  );

/**
 * Puts `item` first in the queue, where a steer the agent refused never goes ahead of it, even
 * after an edit: its id stays in `rt.queuedFirst`.
 */
export const putFirst = (rt: Runtime, item: QueuedInput) => {
  const queued = new Set(rt.queue.map((each) => each.id));
  rt.queuedFirst = new Set([...(rt.queuedFirst ?? [])].filter((id) => queued.has(id)));
  rt.queuedFirst.add(item.id);
  rt.queue.unshift(item);
};

/**
 * Takes the queued item `id` off the queue as it is sent as a steer, or undefined when it is no
 * longer queued. `putBack`, for a steer the agent refused, returns it ahead of the first item that
 * followed it, or else behind what was ahead of it and what was put first meanwhile, so refused
 * items keep their order and interrupting input stays first.
 */
export const takeQueued = (rt: Runtime, id: QueueItemId) => {
  const index = rt.queue.findIndex((queued) => queued.id === id);
  if (index < 0) return undefined;
  const ahead = new Set(rt.queue.slice(0, index).map((queued) => queued.id));
  const behind = new Set(rt.queue.slice(index + 1).map((queued) => queued.id));
  const item = rt.queue.splice(index, 1)[0]!;
  const putBack = Effect.sync(() => {
    const next = rt.queue.findIndex((queued) => behind.has(queued.id));
    const last = rt.queue.findLastIndex(
      (queued) => ahead.has(queued.id) || rt.queuedFirst?.has(queued.id) === true,
    );
    rt.queue.splice(next >= 0 ? next : last + 1, 0, item);
  });
  return { item, putBack };
};

/**
 * Runs one of the agent's events holding the thread's lock, after the steer waiting on its agent
 * when the event came, if any: what the agent says after a steer lands after the steer's message,
 * and what it said before a later steer was sent goes ahead of that one.
 */
export const lockedAfterSteer = <A, E>(
  rt: Runtime,
  effect: Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.suspend(() => {
    const gate = rt.steering;
    return gate === undefined
      ? locked(rt, effect)
      : Deferred.await(gate).pipe(Effect.andThen(locked(rt, effect)));
  });

/**
 * Who stops the turn for interrupting `input` sent while a steer waits on its agent: it doesn't
 * wait behind that steer, but goes first in the queue and stops the turn now. Undefined when no
 * steer waits, or the agent can't be interrupted for input.
 */
export const stopsForInput = (rt: Runtime, input: UserInput): CutOffBy | undefined =>
  rt.steering !== undefined && rt.capabilities?.steerInterrupt === true
    ? senderOf(input)
    : undefined;

const replySoFar = (rt: Runtime, turn: Turn) => {
  const ahead = rt.turn === turn ? storedAhead(rt) : undefined;
  if (ahead !== undefined) return ahead;
  const open = turn.reply === undefined ? undefined : rt.open.get(turn.reply);
  return open !== undefined &&
    !open.finished &&
    !open.nested &&
    open.accumulator.snapshot().parts.some((part) => part.type !== "step-start")
    ? open.messageId
    : undefined;
};

const unconfirmed = (message: GramUIMessage): GramUIMessage => ({
  ...message,
  metadata: { ...message.metadata, unconfirmed: true },
});

/**
 * Saves a steer's `message` before the steer goes out, as `unconfirmed` and where it will stay,
 * telling no client yet; says whether it could.
 */
export const saveSteer = (
  rt: Runtime,
  turn: Turn,
  message: GramUIMessage,
  publish: FeedWriter["publishMessage"],
) => {
  const after = replySoFar(rt, turn);
  return publish(rt, unconfirmed(message), turn.id, {
    ...(after === undefined ? {} : { after }),
    untold: true,
  }).pipe(
    Effect.as(true),
    Effect.catchDefect(() =>
      Effect.logWarning("couldn't save a steer, so it wasn't sent").pipe(
        Effect.annotateLogs({ threadId: rt.threadId }),
        Effect.as(false),
      ),
    ),
  );
};

/**
 * Records a steer of `sent` the agent took into `turn`: the turn's unread steers, and its message,
 * which goes after the turn's reply so far when that reply shows something. One it may or may not
 * have `taken` is kept as `unconfirmed`, so its text is somewhere once it is off the queue; it
 * counts as unread, but not as input the turn's next request starts after.
 */
export const recordTakenSteer = (
  rt: Runtime,
  turn: Turn,
  {
    sent,
    message,
    taken,
  }: {
    readonly sent: UserInput;
    readonly message: GramUIMessage;
    readonly taken: true | SteerUnconfirmed;
  },
  publish: FeedWriter["publishMessage"],
) =>
  Effect.gen(function* () {
    if (taken === true) turn.lastInputAt = yield* Clock.currentTimeMillis;
    if (rt.turn === turn) (rt.unreadSteers ??= []).push({ turnId: turn.id, input: sent });
    const reply = replySoFar(rt, turn);
    yield* publish(
      rt,
      taken === true ? message : unconfirmed(message),
      turn.id,
      reply === undefined ? undefined : { after: reply },
    ).pipe(
      Effect.catchDefect(() =>
        Effect.logWarning("couldn't record a steer the agent took").pipe(
          Effect.annotateLogs({ threadId: rt.threadId }),
        ),
      ),
    );
    if (reply !== undefined) rt.steerSplit = { turnId: turn.id, reply };
  });

import type { AgentSession } from "@gram/agents";
import {
  type GramUIMessage,
  InvalidState,
  type QueueItemId,
  type TurnId,
  type UserInput,
} from "@gram/contracts";
import { randomUUID } from "node:crypto";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { ActingPerson } from "../embedding/person.ts";
import { fromStored, storedActor } from "../host/ownership.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { wordsOfMessage } from "../persistence/thread-words.ts";
import type { ThreadWaitsShape } from "../waits/service.ts";
import type { FeedWriter } from "./feed-writer.ts";
import { makeQueueItemId, type Runtime, type Turn } from "./runtime-state.ts";
import {
  type Outlive,
  putFirst,
  recordTakenSteer,
  saveSteer,
  steerLanded,
  steerSettled,
  steerWaits,
  takeQueued,
  untakenSteer,
} from "./steer-landed.ts";
import type { ThreadSteerOptions } from "./thread-runtimes-shape.ts";
import { inputForAgent, userParts, withSender, writtenIn } from "./user-input.ts";

const unlessClosed = (rt: Runtime, write: Effect.Effect<void>) =>
  write.pipe(Effect.catchDefect((defect) => (rt.closing ? Effect.void : Effect.die(defect))));

/** What sending a steer reads and changes beside the thread's `Runtime`. */
export interface SteerNowDeps {
  readonly store: ThreadStoreShape;
  readonly waits: ThreadWaitsShape;
  readonly outlive: Outlive;
  readonly publishMessage: FeedWriter["publishMessage"];
  readonly withdrawMessage: FeedWriter["withdrawMessage"];
  readonly switchHold: (rt: Runtime) => Effect.Effect<unknown>;
  readonly persistQueue: (rt: Runtime) => Effect.Effect<void>;
  readonly syncQueue: (rt: Runtime) => Effect.Effect<void>;
  readonly withWaitNote: (
    rt: Runtime,
    input: UserInput,
    turnId: TurnId,
  ) => Effect.Effect<UserInput>;
}

/**
 * Steers `queued` into a thread's running turn, holding the lock, and says whether the agent took
 * it: input, or the id of a queued item, which leaves the queue as it is sent and returns to it
 * when refused.
 *
 * Anything but Gram's own notices is saved in the conversation before it goes out, marked
 * `unconfirmed` until the agent answers: a crash from there on keeps it and never sends it again,
 * while one before leaves a queued item queued. The two share an id, so a boot that finds both
 * knows the steer hadn't gone out (`deleteQueuedMessages`).
 *
 * A queued item is saved as sent by whoever wrote it last, who may not be whose call sends it.
 *
 * Input to `keep` (`ThreadSteerOptions`) is on the stored queue until then, and stays there when
 * the agent doesn't take it, which fails as `InvalidState` with `kept`. So does input sent after it
 * in the same turn, unless it interrupts, so messages reach the agent in the order they were sent.
 * It succeeds too when the turn ended first and the queue sent it. A thread that closes meanwhile
 * keeps nothing: that fails without `kept`, and the input leaves the queue.
 */
export const makeSteerNow = ({
  store,
  waits,
  outlive,
  publishMessage,
  withdrawMessage,
  switchHold,
  persistQueue,
  syncQueue,
  withWaitNote,
}: SteerNowDeps) => {
  const send = (
    rt: Runtime,
    session: AgentSession,
    turn: Turn,
    queued: UserInput | QueueItemId,
    { messageId: named, ...options }: ThreadSteerOptions = {},
    still = () => true,
  ) =>
    Effect.gen(function* () {
      if ((yield* switchHold(rt)) !== undefined)
        return yield* new InvalidState({
          threadId: rt.threadId,
          message:
            "Input is held for the orchestrator switch. Wait for it to finish or cancel it before steering.",
        });
      if (options.interrupt !== true && rt.capabilities?.steer !== true) return false;
      const same = () => rt.turn === turn && rt.session === session && still();
      if (!(yield* steerSettled(rt, session, same))) return false;
      return yield* Effect.gen(function* () {
        const item = typeof queued === "string" ? takeQueued(rt, queued) : undefined;
        const sent = typeof queued === "string" ? item?.item.input : queued;
        if (sent === undefined) return false;
        const before = rt.noteHeard;
        const input = yield* withWaitNote(rt, sent, turn.id);
        const messageId = item?.item.id ?? named ?? randomUUID();
        const now = yield* Clock.currentTimeMillis;
        const writer = item === undefined ? undefined : rt.actors.get(item.item.id);
        const stamped =
          writer === undefined
            ? withSender
            : (unstamped: GramUIMessage) =>
                withSender(unstamped).pipe(
                  Effect.provideService(ActingPerson, fromStored(writer)?.person),
                );
        const message = yield* stamped({
          id: messageId,
          role: "user",
          parts: userParts(input, messageId),
          metadata: {
            turnId: turn.id,
            createdAt: now,
            ...writtenIn(input),
            delivery: options.interrupt === true ? "interrupt" : "steer",
          },
        });
        yield* store.addThreadWords(rt.threadId, wordsOfMessage(message));
        const read = yield* inputForAgent(store, rt.threadId, input, rt.identity?.commands);
        const keeps = item !== undefined || sent.author !== "server";
        const refused = Effect.gen(function* () {
          if (item !== undefined)
            yield* Effect.andThen(item.putBack, unlessClosed(rt, syncQueue(rt)));
          if (keeps) yield* unlessClosed(rt, withdrawMessage(rt, messageId));
          return false;
        });
        if (keeps && !(yield* saveSteer(rt, turn, message, publishMessage))) {
          yield* untakenSteer(waits, rt, before);
          return yield* refused;
        }
        if (item !== undefined) yield* syncQueue(rt);
        const taken = yield* steerLanded(
          rt,
          session.steer(read, { ...options, deliveryId: messageId }),
          untakenSteer(waits, rt, before),
          outlive,
        );
        if (taken === false) return yield* refused;
        if (taken === true || keeps)
          yield* recordTakenSteer(rt, turn, { sent, message, taken }, publishMessage);
        return taken === true ? true : yield* taken;
      }).pipe(Effect.uninterruptible);
    });

  const keep = (
    rt: Runtime,
    session: AgentSession,
    turn: Turn,
    input: UserInput,
    { messageId, ...options }: ThreadSteerOptions = {},
  ) =>
    Effect.gen(function* () {
      const id = messageId ?? makeQueueItemId();
      if (options.interrupt === true) putFirst(rt, { id, input });
      else rt.queue.push({ id, input });
      rt.actors.set(id, yield* storedActor);
      rt.queuedAt.set(id, { at: yield* Clock.currentTimeMillis, messages: 1 });
      yield* steerWaits(rt, session) ? syncQueue(rt) : persistQueue(rt);
      const waiting = () => rt.queue.some((queued) => queued.id === id);
      const behindAnother = () =>
        options.interrupt !== true &&
        rt.queue
          .slice(
            0,
            rt.queue.findIndex((queued) => queued.id === id),
          )
          .some((queued) => turn.queuedSteers?.has(queued.id) === true);
      const taken = yield* send(
        rt,
        session,
        turn,
        id,
        options,
        () => !rt.closing && !behindAnother(),
      ).pipe(
        Effect.catchTag("InvalidState", () => Effect.succeed(false)),
        Effect.onExit(() =>
          Effect.sync(() => {
            if (waiting()) (turn.queuedSteers ??= new Set()).add(id);
          }),
        ),
      );
      if (taken || !waiting()) return true;
      if (rt.closing) {
        rt.queue = rt.queue.filter((queued) => queued.id !== id);
        yield* unlessClosed(rt, syncQueue(rt));
        return yield* new InvalidState({
          message: "The thread was closed before the agent got it.",
          threadId: rt.threadId,
          status: rt.status,
        });
      }
      yield* syncQueue(rt);
      return yield* new InvalidState({
        message: behindAnother()
          ? "An earlier message is still queued, so this one waits behind it for when the turn ends."
          : "The agent couldn't take it mid-turn, so it's queued for when the turn ends.",
        threadId: rt.threadId,
        status: rt.status,
        kept: "queue",
      });
    });

  return (
    rt: Runtime,
    session: AgentSession,
    turn: Turn,
    queued: UserInput | QueueItemId,
    options?: ThreadSteerOptions,
    still?: () => boolean,
  ) =>
    options?.keep === true && typeof queued !== "string"
      ? keep(rt, session, turn, queued, options)
      : send(rt, session, turn, queued, options, still);
};

import { embeddingOn, type ThreadId } from "@gram/contracts";
import {
  CAN_WAIT_HEADER,
  EMBEDDING_WIRE_VERSION,
  LiveAnswer,
  type LivePush,
} from "@gram/contracts/server";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { type EndpointConfig, ServerConfig } from "../config.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import type { LiveTurn } from "../runtime/thread-runtimes-shape.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { postJson } from "./endpoint.ts";
import { makePieces, sizeOf, TURN_BYTES } from "./live-pieces.ts";

/** How often a followed turn's new text is sent. */
export const LIVE_EVERY = Duration.millis(250);
const ASK_EVERY_MS = 1_000;
const STILL_HERE_MS = 60_000;
const RETRY_MAX_MS = 5_000;

const decodeAnswer = Schema.decodeUnknownEffect(LiveAnswer);

type Turn = LivePush["turns"][number];
type Piece = Turn["pieces"][number];

interface Sent {
  readonly seq: number;
  readonly rev: number;
  readonly at: number;
  readonly pieces: ReadonlyMap<string, Piece>;
}

export interface LiveTextOptions {
  readonly send: (push: LivePush) => Effect.Effect<unknown, { readonly message: string }>;
  readonly turns: Effect.Effect<ReadonlyArray<LiveTurn>>;
  readonly on: Effect.Effect<boolean>;
  readonly every?: Duration.Duration;
}

const keyOf = (piece: Piece) => JSON.stringify([piece.message, piece.part, piece.piece]);

/**
 * Sends what the turns under way write, for as long as it runs, of the threads the receiver says
 * somebody follows. A thread whose last send the receiver doesn't hold is sent whole, and so is
 * each after a send that failed, since it may have arrived all the same. A followed turn that
 * writes nothing says now and then that it is still there. What is too much for one send waits for
 * the next. Where a later server's text is held,
 * this one sends none. Nothing waits for it and nothing is kept.
 */
export const sendLiveText = (options: LiveTextOptions): Effect.Effect<never> =>
  Effect.gen(function* () {
    const run = yield* Clock.currentTimeMillis;
    const piecesOf = makePieces();
    const sent = new Map<ThreadId, Sent>();
    let watched: LiveAnswer["watched"] = [];
    let running = new Set<ThreadId>();
    let rev = 0;
    let askedAt = Number.NEGATIVE_INFINITY;
    let wait = 0;

    const step = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const underWay = yield* options.turns;
      const turns = underWay.length > 0 && (yield* options.on) ? underWay : [];
      const under = new Set(turns.map(({ threadId }) => threadId));
      const over = [...running].filter((threadId) => !under.has(threadId));
      const begun = turns.some(({ threadId }) => !running.has(threadId));
      const held = new Map(watched.map((each) => [each.threadId, each]));
      const next = new Map<ThreadId, Sent>();
      let bytes = 0;
      const changed = turns.flatMap((turn): Array<Turn> => {
        const holds = held.get(turn.threadId);
        if (holds === undefined || (holds.run ?? 0) > run) return [];
        const before = sent.get(turn.threadId);
        const goesOn = before !== undefined && holds.run === run && holds.rev === before.rev;
        if (goesOn && before.seq === turn.seq && now - before.at < STILL_HERE_MS) return [];
        const all = new Map(piecesOf(turn).map((piece) => [keyOf(piece), piece]));
        const open = new Set<string>(turn.messages.map(({ id }) => id));
        const shrank =
          goesOn &&
          [...before.pieces].some(([key, { message }]) => !all.has(key) && open.has(message));
        const full = !goesOn || shrank;
        const pieces = [...all].flatMap(([key, piece]) =>
          full || before.pieces.get(key)?.body !== piece.body ? [piece] : [],
        );
        const size = sizeOf(pieces.map(({ body }) => body));
        if (bytes > 0 && bytes + size > TURN_BYTES) return [];
        bytes += size;
        rev += 1;
        next.set(turn.threadId, {
          seq: turn.seq,
          rev,
          at: now,
          pieces: all,
        });
        const messages = turn.messages.map(({ id, parts }) => ({ id, parts: parts.length }));
        const { threadId, turnId } = turn;
        return [{ threadId, turnId, rev, full, messages, pieces }];
      });
      if (
        changed.length === 0 &&
        over.length === 0 &&
        !begun &&
        (turns.length === 0 || now - askedAt < ASK_EVERY_MS)
      )
        return;
      askedAt = now;
      const push: LivePush = { v: EMBEDDING_WIRE_VERSION, run, turns: changed, over };
      const answer = yield* options.send(push).pipe(Effect.flatMap(decodeAnswer));
      watched = answer.watched;
      running = under;
      for (const threadId of over) sent.delete(threadId);
      for (const [threadId, each] of next) sent.set(threadId, each);
      const followed = new Set(watched.map(({ threadId }) => threadId));
      for (const threadId of sent.keys()) if (!followed.has(threadId)) sent.delete(threadId);
    });

    const every = Duration.toMillis(options.every ?? LIVE_EVERY);
    return yield* step.pipe(
      Effect.tap(() => Effect.sync(() => (wait = 0))),
      Effect.catchCause((cause) =>
        Effect.logDebug("live text: a send could not be made", cause).pipe(
          Effect.andThen(
            Effect.sync(() => {
              sent.clear();
              wait = Math.min(RETRY_MAX_MS, Math.max(every, wait * 2));
            }),
          ),
        ),
      ),
      Effect.andThen(Effect.suspend(() => Effect.sleep(Duration.millis(every + wait)))),
      Effect.forever,
    );
  });

const TIMEOUT_MS = 5_000;

const sendTo = (endpoint: EndpointConfig) => (push: LivePush) =>
  postJson(endpoint, push, TIMEOUT_MS, { [CAN_WAIT_HEADER]: "1" });

/** The server's own, where its deployment names a receiver (`GRAM_EVENT_SINK_LIVE_URL`). */
export const LiveTextLive: Layer.Layer<never, never, ServerConfig | ThreadStore | ThreadRuntimes> =
  Layer.effectDiscard(
    Effect.gen(function* () {
      const { liveText } = yield* ServerConfig;
      if (liveText === undefined) return;
      const store = yield* ThreadStore;
      const runtimes = yield* ThreadRuntimes;
      yield* sendLiveText({
        send: sendTo(liveText),
        turns: runtimes.liveTurns,
        on: Effect.map(store.getSettings, embeddingOn),
      }).pipe(Effect.forkScoped);
    }),
  );

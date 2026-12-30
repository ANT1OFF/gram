import {
  EMBEDDING_WIRE_VERSION,
  CAN_WAIT_HEADER,
  SinkAck,
  type SinkBatch,
  type SinkEvent,
} from "@gram/contracts/server";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type { EndpointConfig } from "../config.ts";
import { postJson } from "./endpoint.ts";
import type { Outbox } from "./outbox.ts";

/** How a batch is sent where it isn't POSTed to an endpoint here: its answer, as the ack's JSON. */
export type SinkSend = (batch: SinkBatch) => Effect.Effect<unknown, { readonly message: string }>;

/**
 * What a server tells by itself, with nobody at work in it: a person's computer that came or went,
 * and a feature's card that moved. Work that comes with either is told by events of its own.
 */
export const HAPPENS_WITH_NOBODY_AT_WORK: ReadonlySet<string> = new Set([
  "device.connected",
  "device.disconnected",
  "featureCard.upsert",
]);

const decodeAck = Schema.decodeUnknownOption(SinkAck);

interface SinkSenderOptions<R> {
  readonly outbox: Outbox;
  readonly endpoint: EndpointConfig | SinkSend;
  readonly isOn: Effect.Effect<boolean, never, R>;
  readonly wake: Queue.Queue<true>;
  readonly newSource: Effect.Effect<void>;
  readonly batchSize: number;
  readonly batchBytes: number | undefined;
  readonly timeoutMs: number;
  readonly retryBase: Duration.Duration;
  readonly retryMax: Duration.Duration;
  readonly recheck: Duration.Duration;
}

/**
 * Sends what the outbox holds, in order, for as long as it runs. While everything unsent happened
 * with nobody at work, the send says that it can wait (`CAN_WAIT_HEADER`): a receiver that is
 * asleep may drop it, and it goes again later, or at once with the next event that can't wait.
 */
export const sendOutbox = <R>(options: SinkSenderOptions<R>): Effect.Effect<void, never, R> => {
  const { outbox, endpoint, wake, retryBase, retryMax } = options;

  const sendOnce = Effect.gen(function* () {
    const confirmed = outbox.confirmed();
    const held: ReadonlyArray<SinkEvent> = outbox.after(confirmed, options.batchSize);
    if (held.length === 0) return "empty" as const;
    let events = held;
    const { batchBytes } = options;
    if (batchBytes !== undefined) {
      let bytes = 0;
      const fits = held.findIndex((event) => (bytes += JSON.stringify(event).length) > batchBytes);
      if (fits !== -1) events = held.slice(0, Math.max(1, fits));
    }
    const sentTo = events.at(-1)!.seq;
    const canWait =
      sentTo === outbox.last() && events.every(({ type }) => HAPPENS_WITH_NOBODY_AT_WORK.has(type));
    const source = outbox.source();
    const batch: SinkBatch = { v: EMBEDDING_WIRE_VERSION, source, events };
    const sent =
      typeof endpoint === "function"
        ? endpoint(batch)
        : postJson(endpoint, batch, options.timeoutMs, canWait ? { [CAN_WAIT_HEADER]: "1" } : {});
    const answer = yield* sent.pipe(
      Effect.map(decodeAck),
      Effect.catch((error) =>
        (canWait ? Effect.logDebug : Effect.logWarning)(
          "event sink: a batch was not delivered",
        ).pipe(
          Effect.annotateLogs({ reason: error.message, from: events[0]!.seq }),
          Effect.as(Option.none<SinkAck>()),
        ),
      ),
    );
    const failed = canWait ? ("waits" as const) : ("failed" as const);
    if (Option.isNone(answer)) return failed;
    const { ack } = answer.value;
    if (outbox.source() !== source) return "failed" as const;
    if (ack > sentTo) {
      yield* Effect.logWarning("event sink: the receiver acked past what it was sent").pipe(
        Effect.annotateLogs({ ack, sentTo }),
      );
      return "failed" as const;
    }
    if (!outbox.confirm(ack)) {
      yield* Effect.logError("event sink: the receiver's ack can't be answered; new source").pipe(
        Effect.annotateLogs({ ack, last: outbox.last(), confirmed }),
      );
      yield* options.newSource;
      return "failed" as const;
    }
    return ack > confirmed ? ("sent" as const) : failed;
  });

  return Effect.gen(function* () {
    let wait = retryBase;
    while (true) {
      const outcome = yield* Effect.gen(function* () {
        if (!(yield* options.isOn)) return "off" as const;
        return yield* sendOnce;
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logError("event sink: a send could not be made", cause).pipe(
                Effect.as("failed" as const),
              ),
        ),
      );
      if (outcome === "off") {
        yield* Queue.take(wake).pipe(Effect.timeoutOption(options.recheck));
      } else if (outcome === "sent") {
        wait = retryBase;
      } else if (outcome === "empty") {
        wait = retryBase;
        yield* Queue.take(wake).pipe(Effect.timeoutOption(options.recheck));
      } else {
        yield* outcome === "waits"
          ? Queue.take(wake).pipe(Effect.timeoutOption(wait))
          : Effect.sleep(wait);
        wait = Duration.min(Duration.times(wait, 2), retryMax);
      }
    }
  }).pipe(Effect.catchCause((cause) => Effect.logError("event sink: the sender stopped", cause)));
};

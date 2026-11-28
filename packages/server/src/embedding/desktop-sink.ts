import { hostedAsksOn, type AsksTarget } from "@gram/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ServerConfig, type ServerConfigShape } from "../config.ts";
import { EventHub } from "../events/event-hub.ts";
import { OrchestrationMemory } from "../orchestration/memory.ts";
import { ThreadStore, type ThreadStoreShape } from "../persistence/thread-store.ts";
import { type DesktopAsksPortShape, desktopAsksPortHere } from "./desktop-asks-port.ts";
import {
  EventSink,
  type EventSinkOptions,
  type EventSinkShape,
  makeEventSink,
  recorded,
  type SinkRecord,
} from "./event-sink.ts";
import { storeSinkReaders } from "./sink-readers.ts";

/**
 * What the desktop's sink keeps of what is recorded: asks alone. `ask.opened` and `ask.resolved`
 * as they are, and `sink.started` with only what is open now, never the threads. Every other
 * event (threads, statuses, usage, decisions, feature cards, messages) is dropped before it is
 * kept, so it never leaves this computer.
 */
export const asksOnly = (events: ReadonlyArray<SinkRecord>): ReadonlyArray<SinkRecord> =>
  events.flatMap((event): ReadonlyArray<SinkRecord> => {
    if (event.type === "ask.opened" || event.type === "ask.resolved") return [event];
    if (event.type !== "sink.started") return [];
    const { openAsks, restarted } = event.data;
    return [
      {
        type: "sink.started",
        data: {
          ...(Array.isArray(openAsks) ? { openAsks } : { openAsks: [] }),
          ...(restarted === true ? { restarted: true } : {}),
        },
      },
    ];
  });

/** The desktop sink's outbox, beside the server's database and apart from a deployment's sink. */
export const desktopSinkFile = (dataDir: string): string => join(dataDir, "desktop-asks.db");

/**
 * The sink a desktop app runs for a hosted server it is signed in to: asks only (`asksOnly`),
 * sent through the app with the person's sign-in (`port`), while `hostedAsksOn` and the app has
 * somewhere to send them. A change of server or workspace starts afresh, so the new one opens
 * with everything open. Offline, batches wait in the outbox and are tried again, slowly.
 */
export const makeDesktopSink = (
  port: DesktopAsksPortShape,
  store: ThreadStoreShape,
  readers: Pick<EventSinkOptions, "openAsks" | "waits" | "workerQuestions" | "orchestrators">,
  options: Pick<EventSinkOptions, "file" | "events" | "recheck" | "retryBase" | "retryMax">,
): Effect.Effect<EventSinkShape, never, Scope.Scope> => {
  let target: AsksTarget | undefined;
  return makeEventSink({
    ...readers,
    ...options,
    endpoint: (batch) =>
      Effect.gen(function* () {
        const to = target;
        if (to === undefined) return yield* Effect.fail({ message: "nowhere to send asks" });
        const sent = yield* port.send(to.origin, to.workspaceId, batch);
        if (!sent.ok) return yield* Effect.fail({ message: sent.why });
        return { ack: sent.ack };
      }),
    keep: asksOnly,
    destination: () =>
      target === undefined ? undefined : `${target.origin} ${target.workspaceId}`,
    on: Effect.gen(function* () {
      if (!hostedAsksOn(yield* store.getSettings)) return false;
      target = yield* port.target();
      return target !== undefined;
    }),
    threads: store.listThreads,
    batchSize: 16,
  });
};

/**
 * The desktop sink where the server runs in the desktop app, which supplies the port; elsewhere
 * none. Only for a server with no deployment's sink of its own.
 */
export const desktopSinkHere = (
  config: Pick<ServerConfigShape, "dataDir" | "databaseFile">,
): Effect.Effect<EventSinkShape, never, ThreadStore | EventHub | Scope.Scope> =>
  Effect.gen(function* () {
    const port = desktopAsksPortHere();
    if (port === undefined) return EventSink.off;
    const store = yield* ThreadStore;
    const hub = yield* EventHub;
    const memory = yield* OrchestrationMemory.pipe(
      Effect.provide(OrchestrationMemory.layerAt(join(config.dataDir, "orchestration"))),
    );
    const inMemory = config.databaseFile === ":memory:";
    if (!inMemory) mkdirSync(config.dataDir, { recursive: true });
    return yield* makeDesktopSink(port, store, storeSinkReaders(store, memory), {
      file: inMemory ? ":memory:" : desktopSinkFile(config.dataDir),
      events: hub.internalEvents(recorded, "desktop asks"),
      recheck: Duration.seconds(10),
      retryMax: Duration.minutes(5),
    });
  });

/**
 * The server's sink: the deployment's, where `GRAM_EVENT_SINK_URL` names one (`EventSink.layer`),
 * else the desktop app's asks for a hosted server it is signed in to, else none.
 */
export const eventSinkHere: Layer.Layer<EventSink, never, ServerConfig | ThreadStore | EventHub> =
  Layer.unwrap(
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      return config.eventSink === undefined
        ? Layer.effect(EventSink, desktopSinkHere(config))
        : EventSink.layer;
    }),
  );

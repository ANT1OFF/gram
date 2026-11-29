import { NotFound, type ServerEvent, type WorkspaceId } from "@gram/contracts";
import { type AsksTarget, desktopAskTitle } from "@gram/contracts/host";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import type * as Stream from "effect/Stream";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ServerConfig, type ServerConfigShape } from "../config.ts";
import { EventHub, type OwnEvent } from "../events/event-hub.ts";
import { OrchestrationMemory, type OrchestrationMemoryShape } from "../orchestration/memory.ts";
import { ThreadStore, type ThreadStoreShape } from "../persistence/thread-store.ts";
import { type DesktopAsksPortShape, desktopAsksPortHere } from "./desktop-asks-port.ts";
import {
  EventSink,
  type EventSinkShape,
  makeEventSink,
  recorded,
  type SinkRecord,
} from "./event-sink.ts";
import { storeSinkReaders } from "./sink-readers.ts";

/**
 * What a desktop's sink keeps of what is recorded, for one target: the asks of its local
 * workspaces (`local`) alone, and of each only what it may send. `ask.opened` keeps its id, kind,
 * a wait's kind, its card key and a fixed title of its kind and tool (`desktopAskTitle`); `ask.resolved` its id
 * and how it ended; `sink.started` what is open. An ask's text, copy, link, command, choices or
 * plan, who answered and the proof, and every other event (threads, statuses, usage, decisions,
 * feature cards, messages) are dropped before anything is kept, so they never leave this computer.
 */
export const minimalAsks =
  (local: ReadonlySet<string>, opaque: (id: string) => string) =>
  (events: ReadonlyArray<SinkRecord>): ReadonlyArray<SinkRecord> =>
    events.flatMap((event): ReadonlyArray<SinkRecord> => {
      const { data } = event;
      if (event.type === "sink.started")
        return [
          {
            type: "sink.started",
            data: {
              openAsks: (Array.isArray(data["openAsks"]) ? data["openAsks"] : []).flatMap(
                (each: unknown) => {
                  const id =
                    typeof each === "object" && each !== null
                      ? (each as { id?: unknown }).id
                      : each;
                  const shown =
                    typeof each === "object" && each !== null
                      ? (each as { shown?: unknown }).shown
                      : undefined;
                  return typeof id === "string"
                    ? [{ id: opaque(id), ...(typeof shown === "string" ? { shown } : {}) }]
                    : [];
                },
              ),
              ...(data["restarted"] === true ? { restarted: true } : {}),
            },
          },
        ];
      if (event.workspaceId === undefined || !local.has(event.workspaceId)) return [];
      const where = {
        workspaceId: event.workspaceId,
        ...(event.threadId === undefined ? {} : { threadId: event.threadId }),
      };
      if (event.type === "ask.resolved")
        return [
          {
            type: "ask.resolved",
            ...where,
            data: {
              id: opaque(String(data["id"])),
              how: data["how"],
              ...(typeof data["ending"] === "string" ? { ending: data["ending"] } : {}),
            },
          },
        ];
      if (event.type !== "ask.opened") return [];
      return [
        {
          type: "ask.opened",
          ...where,
          data: {
            id: opaque(String(data["id"])),
            kind: data["kind"],
            ...(data["kind"] === "wait" ? { wait: data["wait"] } : {}),
            ...(typeof data["shown"] === "string" ? { shown: data["shown"] } : {}),
            title: desktopAskTitle(data),
          },
        },
      ];
    });

/**
 * The store as one target's sink reads it: only the threads and workspaces of the local
 * workspaces the person authorized for it, so nothing of another workspace is read into it.
 */
export const storeOfWorkspaces = (
  store: ThreadStoreShape,
  local: ReadonlySet<string>,
): ThreadStoreShape => ({
  ...store,
  listThreads: store.listThreads.pipe(
    Effect.map((threads) =>
      threads.filter((thread) => thread.workspaceId !== undefined && local.has(thread.workspaceId)),
    ),
  ),
  listWorkspaces: store.listWorkspaces.pipe(
    Effect.map((states) => states.filter((state) => local.has(state.workspace.id))),
  ),
  getWorkspace: (id: WorkspaceId) =>
    local.has(id)
      ? store.getWorkspace(id)
      : Effect.fail(new NotFound({ entity: "workspace", id, message: "not this sink's" })),
});

/**
 * A target as its outbox is named: the server, its workspace, the sign-in and the local
 * workspaces it takes. What is queued for one is never sent to another; a change of any of them
 * is another target, another file.
 */
export const desktopTargetKey = (target: AsksTarget): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        target.origin,
        target.workspaceId,
        target.account,
        [...target.local].toSorted(),
      ]),
    )
    .digest("hex")
    .slice(0, 24);

/** A target's outbox, beside the server's database and apart from a deployment's sink. */
export const desktopSinkFile = (dataDir: string, key: string): string =>
  join(dataDir, `desktop-asks-${key}.db`);

/**
 * How a target's ask ids leave this computer: `d-` and an HMAC of the local id under this
 * computer's key and the target, so the server sees a stable token for each ask and never an id
 * Gram or an agent chose. Nothing comes back by it: a desktop's asks are answered here.
 */
export const opaqueIds =
  (key: Buffer, target: string) =>
  (id: string): string =>
    `d-${createHmac("sha256", key).update(target).update("\0").update(id).digest("hex").slice(0, 32)}`;

const idKeyAt = (dataDir: string | undefined): Buffer => {
  if (dataDir === undefined) return randomBytes(32);
  const file = join(dataDir, "desktop-asks.key");
  try {
    const held = readFileSync(file);
    if (held.length === 32) return held;
  } catch {}
  const made = randomBytes(32);
  writeFileSync(file, made, { mode: 0o600 });
  return made;
};

export interface DesktopSinksOptions {
  /** The key ask ids are made opaque with (`opaqueIds`); absent, this computer's own. */
  readonly idKey?: Buffer;
  /** Where outboxes are kept, or none in memory. */
  readonly dataDir?: string;
  readonly events: () => Stream.Stream<ServerEvent | OwnEvent>;
  /** How often the app is asked where asks may go; a target gone stops at once. */
  readonly recheck?: Duration.Duration;
  readonly retryBase?: Duration.Duration;
  readonly retryMax?: Duration.Duration;
}

/**
 * The desktop app's sinks, one per target the person authorized there (`AsksTarget`): each sends
 * only its local workspaces' asks, minimal (`minimalAsks`), to its one destination through the
 * app, with the person's sign-in, from an outbox of its own (`desktopSinkFile`). A target the app
 * no longer names is stopped and its outbox deleted, so nothing it queued goes anywhere else.
 * Offline, batches wait and are tried again, slowly.
 */
export const runDesktopSinks = (
  port: DesktopAsksPortShape,
  store: ThreadStoreShape,
  memory: Pick<OrchestrationMemoryShape, "read">,
  options: DesktopSinksOptions,
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.gen(function* () {
    const running = new Map<string, { readonly scope: Scope.Closeable; readonly file: string }>();
    const idKey = options.idKey ?? idKeyAt(options.dataDir);
    const stop = (key: string) =>
      Effect.gen(function* () {
        const held = running.get(key);
        if (held === undefined) return;
        running.delete(key);
        yield* Scope.close(held.scope, Exit.void);
        if (held.file !== ":memory:")
          yield* Effect.sync(() => {
            for (const end of ["", "-wal", "-shm"]) rmSync(`${held.file}${end}`, { force: true });
          });
      });
    const start = (key: string, target: AsksTarget) =>
      Effect.gen(function* () {
        const local = new Set(target.local);
        const scoped = storeOfWorkspaces(store, local);
        const file =
          options.dataDir === undefined ? ":memory:" : desktopSinkFile(options.dataDir, key);
        const scope = yield* Scope.make();
        running.set(key, { scope, file });
        const readers = storeSinkReaders(scoped, memory);
        yield* makeEventSink({
          ...readers,
          workerQuestions: (workspaceId) =>
            workspaceId !== undefined && !local.has(workspaceId)
              ? Effect.succeed([])
              : readers.workerQuestions(workspaceId),
          endpoint: (batch) =>
            Effect.gen(function* () {
              const sent = yield* port.send(
                target.origin,
                target.workspaceId,
                target.account,
                batch,
              );
              if (!sent.ok) return yield* Effect.fail({ message: sent.why });
              return { ack: sent.ack };
            }),
          keep: minimalAsks(local, opaqueIds(idKey, key)),
          file,
          on: Effect.succeed(true),
          threads: scoped.listThreads,
          events: options.events(),
          batchSize: 16,
          batchBytes: 128 * 1024,
          ...(options.retryBase === undefined ? {} : { retryBase: options.retryBase }),
          retryMax: options.retryMax ?? Duration.minutes(5),
        }).pipe(Scope.provide(scope));
      });
    const follow = Effect.gen(function* () {
      const targets = yield* port.targets();
      const wanted = new Map(targets.map((target) => [desktopTargetKey(target), target]));
      for (const key of running.keys()) if (!wanted.has(key)) yield* stop(key);
      for (const [key, target] of wanted) if (!running.has(key)) yield* start(key, target);
    }).pipe(
      Effect.catchCause((cause) => Effect.logWarning("desktop asks: targets not read", cause)),
    );
    yield* Effect.addFinalizer(() =>
      Effect.forEach([...running.values()], (held) => Scope.close(held.scope, Exit.void), {
        discard: true,
      }),
    );
    yield* Effect.gen(function* () {
      while (true) {
        yield* follow;
        yield* Effect.sleep(options.recheck ?? Duration.seconds(10));
      }
    }).pipe(Effect.forkScoped);
  });

/**
 * The desktop app's sinks where the server runs in the app, which supplies the port; elsewhere
 * none. The service itself records nothing: a desktop has no deployment's sink.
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
    yield* runDesktopSinks(port, store, memory, {
      ...(inMemory ? {} : { dataDir: config.dataDir }),
      events: () => hub.internalEvents(recorded, "desktop asks"),
    });
    return EventSink.off;
  });

/**
 * The server's sink: the deployment's, where `GRAM_EVENT_SINK_URL` names one (`EventSink.layer`),
 * else the desktop app's asks for the hosted servers the person authorized, else none.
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

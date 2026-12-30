import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as FiberMap from "effect/FiberMap";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import {
  type Runtime,
  feedLocked,
  type InFlight,
  SLOW_PERSIST_MS,
  PERSIST_SPACING,
  openReply,
  locked,
  withDataPart,
  RESUME_MAX_MESSAGES,
  type GetRuntime,
  atRest,
} from "./runtime-state.ts";
import type { LiveFeedEvent, ThreadFeedItem, EventHubShape } from "../events/event-hub.ts";
import {
  FEED_WINDOW_TURNS,
  type GramUIMessage,
  type GramUIMessageChunk,
  InvalidState,
  MessageId,
  type ThreadId,
  type TurnEnd,
  type TurnId,
  type UsageSummary,
  type ThreadNotFound,
  type ToolOutput,
  type ToolOutputEvent,
  toolOutputEvent,
} from "@gram/contracts";
import { chunkOutput } from "../outputs/observed.ts";
import { MessageAccumulator } from "./message-accumulator.ts";
import { commandThreadsOn, rememberClosedLane, rememberCommandResult } from "./command-activity.ts";
import { randomUUID } from "node:crypto";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import {
  DATA_MESSAGE_PREFIX,
  fullerCopy,
  isTopReply,
  storedAhead,
  storedReply,
  withCard,
} from "./restored-cards.ts";
import { makeStoredReplies, type StoredReplies } from "./stored-replies.ts";
import type { NotifyObservers } from "./runtime-observer.ts";
import type { ThreadRuntimesShape } from "./thread-runtimes-shape.ts";

/** How stale a streaming message's search index row may get. */
export const SEARCH_REFRESH_MS = 5_000;

/** The waits between a timed refresh's tries while another connection holds the write lock. */
export const SEARCH_REFRESH_RETRY_MS = [100, 200, 400, 800, 1_600, 3_200] as const;

/** How often a watched tool call's new output is sent. */
export const TOOL_OUTPUT_EVERY = "100 millis";

const monotonicMs = Effect.map(Clock.monotonicTimeNanos, (nanos) => Number(nanos / 1_000_000n));

/** What the feed writer reads: the stored transcript, the live feed and the runtime's observers. */
export interface FeedWriterDeps {
  readonly store: ThreadStoreShape;
  readonly hub: EventHubShape;
  readonly notifyObservers: NotifyObservers;
  /** The pending search refreshes, one per message (`persist`); the runtimes' scope stops them. */
  readonly searchRefreshes: FiberMap.FiberMap<string>;
}

/**
 * `chunk` folded into the replay's last item, when both are deltas of one text or reasoning part
 * and neither carries provider metadata: replayed, the one delta reads as the run it stands for.
 * `undefined` when they don't fold.
 */
export const mergedDelta = (
  last: ThreadFeedItem | undefined,
  chunk: GramUIMessageChunk,
): GramUIMessageChunk | undefined => {
  if (chunk.type !== "text-delta" && chunk.type !== "reasoning-delta") return undefined;
  const previous = last?.event.type === "chunk" ? last.event.chunk : undefined;
  if (
    previous?.type !== chunk.type ||
    previous.id !== chunk.id ||
    previous.providerMetadata !== undefined ||
    chunk.providerMetadata !== undefined
  )
    return undefined;
  return { ...chunk, delta: `${previous.delta}${chunk.delta}` };
};

/**
 * The ids of a thread's messages stored only in part as they stream (`InFlight.settled`), which
 * the event sink's backfill leaves to be sent when they settle.
 */
export const unsettledIn =
  (runtimes: ReadonlyMap<ThreadId, Runtime>) =>
  (threadId: ThreadId): ReadonlySet<string> => {
    const streaming = new Set<string>();
    for (const inFlight of runtimes.get(threadId)?.open.values() ?? []) {
      if (!inFlight.settled) streaming.add(inFlight.messageId);
    }
    return streaming;
  };

const closeIn = (rt: Runtime, messageId: MessageId) => {
  if (rt.turn === undefined) return;
  (rt.turn.closed ??= new Set()).add(messageId);
};

const reservePlacesAboveSteers = (
  messages: ReadonlyArray<GramUIMessage>,
  open: Runtime["open"],
) => {
  const lastSteer = messages.findLastIndex((message) => message.metadata?.delivery !== undefined);
  return messages.flatMap((message, index): GramUIMessage[] => {
    if (!open.has(MessageId.make(message.id))) return [message];
    return index < lastSteer ? [{ id: message.id, role: message.role, parts: [] }] : [];
  });
};

export const makeFeedWriter = ({
  store,
  hub,
  notifyObservers,
  searchRefreshes,
}: FeedWriterDeps) => {
  const publishFeed = (rt: Runtime, event: LiveFeedEvent) =>
    Effect.suspend(() => {
      const item: ThreadFeedItem = { threadId: rt.threadId, seq: ++rt.seq, event };
      return hub.publishFeed(item).pipe(Effect.as(item));
    });

  const settled = (rt: Runtime, messageId: string) =>
    hub.publishOwn({ type: "message.settled", threadId: rt.threadId, messageId });

  const publishMessage = (
    rt: Runtime,
    message: GramUIMessage,
    turnId?: TurnId,
    options?: { readonly after?: MessageId; readonly untold?: boolean },
  ) =>
    feedLocked(
      rt,
      Effect.gen(function* () {
        const before = options?.after === undefined ? undefined : rt.open.get(options.after);
        if (before !== undefined && !before.finished && fullerCopy(rt, before) === undefined) {
          yield* persist(rt, before);
          before.unsaved = false;
        }
      }).pipe(
        Effect.andThen(store.upsertMessage(rt.threadId, message, turnId)),
        Effect.flatMap((rev) =>
          options?.untold === true
            ? Effect.void
            : publishFeed(rt, { type: "message", message, rev }).pipe(
                Effect.andThen(settled(rt, message.id)),
              ),
        ),
      ),
    );

  const replaceFeed = (rt: Runtime) =>
    Effect.gen(function* () {
      const { messages, earlier } = yield* store.recentMessages(rt.threadId, FEED_WINDOW_TURNS);
      const rev = (yield* store.feedRevision(rt.threadId))?.rev ?? 0;
      yield* publishFeed(rt, { type: "messages", messages, ...(earlier ? { earlier } : {}) });
      yield* publishFeed(rt, { type: "caughtUp", rev });
    });

  const withdrawMessage = (rt: Runtime, messageId: string) =>
    feedLocked(
      rt,
      Effect.gen(function* () {
        if (yield* store.deleteMessage(rt.threadId, messageId)) yield* replaceFeed(rt);
      }),
    );

  const searchIndexedAt = new WeakMap<InFlight, number>();

  const refreshLater = (rt: Runtime, inFlight: InFlight, at: number) =>
    Effect.gen(function* () {
      const delayMs = Math.max(0, at - (yield* monotonicMs));
      for (const waitMs of [delayMs, ...SEARCH_REFRESH_RETRY_MS]) {
        yield* Effect.sleep(waitMs);
        if (yield* store.refreshSearch(rt.threadId, inFlight.messageId)) {
          searchIndexedAt.set(inFlight, yield* monotonicMs);
          return;
        }
      }
      yield* Effect.logWarning("search: the write lock stayed held; a streaming message waits");
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("search: couldn't refresh a streaming message").pipe(
          Effect.annotateLogs({ threadId: rt.threadId, cause: String(cause) }),
        ),
      ),
    );

  const persist = (rt: Runtime, inFlight: InFlight, turnOver = false) =>
    Effect.gen(function* () {
      const whole = inFlight.finished && inFlight.accumulator.preliminaryTools().length === 0;
      const now = yield* monotonicMs;
      const last = searchIndexedAt.get(inFlight);
      const refresh = whole || last === undefined || now - last >= SEARCH_REFRESH_MS;
      const key = `${rt.threadId} ${inFlight.messageId}`;
      const tells = whole || (turnOver && inFlight.finished);
      if (refresh) {
        searchIndexedAt.set(inFlight, now);
        yield* FiberMap.remove(searchRefreshes, key);
      }
      if (!tells) inFlight.settled = false;
      const rev = yield* store.upsertMessage(
        rt.threadId,
        inFlight.accumulator.snapshot(),
        inFlight.turnId,
        { streaming: !refresh },
      );
      if (!refresh) {
        yield* FiberMap.run(
          searchRefreshes,
          key,
          refreshLater(rt, inFlight, (last ?? now) + SEARCH_REFRESH_MS),
          { onlyIfMissing: true },
        );
      }
      if (tells) {
        inFlight.settled = true;
        yield* settled(rt, inFlight.messageId);
      }
      return rev;
    });

  const noteOutput = (
    rt: Runtime,
    chunk: GramUIMessageChunk,
    toolPart: Parameters<typeof chunkOutput>[1],
  ) => {
    const output = chunkOutput(chunk, toolPart);
    return output === undefined
      ? Effect.void
      : notifyObservers(rt.threadId, "onOutput", (observer) =>
          observer.onOutput?.(rt.threadId, output),
        );
  };

  const goesOn = (
    rt: Runtime,
    messageId: MessageId,
    stored: GramUIMessage,
    chunk: GramUIMessageChunk,
  ) =>
    Effect.gen(function* () {
      const turn = rt.turn;
      if (
        turn === undefined ||
        stored.role !== "assistant" ||
        messageId.startsWith(DATA_MESSAGE_PREFIX) ||
        stored.metadata?.turnEnd !== undefined ||
        turn.closed?.has(messageId) === true
      )
        return false;
      const placed = yield* store.getMessageTurn(rt.threadId, messageId);
      if (placed?.turnId !== turn.id) return false;
      const lane = stored.metadata?.parentToolUseId;
      if (lane !== undefined)
        return (
          turn.takenUp === true &&
          chunk.type === "start" &&
          chunk.messageMetadata?.parentToolUseId === lane
        );
      const latest = (yield* store.turnMessages(rt.threadId, turn.id)).filter(isTopReply).at(-1);
      return latest?.id === messageId;
    });

  const appendChunkLocked = (rt: Runtime, messageId: MessageId, chunk: GramUIMessageChunk) =>
    Effect.gen(function* () {
      if (chunk.type === "finish" || chunk.type === "abort")
        yield* restoreCards(rt, rt.open.get(messageId), true);
      yield* takeChunk(rt, messageId, chunk);
      yield* restoreCards(rt, rt.open.get(messageId), false);
    });

  const takeChunk = (rt: Runtime, messageId: MessageId, incoming: GramUIMessageChunk) =>
    Effect.gen(function* () {
      let chunk = incoming;
      let inFlight = rt.open.get(messageId);
      if (inFlight === undefined) {
        if (rt.turn?.refused?.has(messageId) === true) return;
        const stored = yield* store.getMessage(rt.threadId, messageId);
        if (stored !== undefined && !(yield* goesOn(rt, messageId, stored, chunk))) {
          if (rt.turn !== undefined) (rt.turn.refused ??= new Set()).add(messageId);
          yield* Effect.logWarning("a reply named a message that isn't one under way").pipe(
            Effect.annotateLogs({ threadId: rt.threadId, messageId }),
          );
          return;
        }
        if (chunk.type === "start" && chunk.messageMetadata?.createdAt === undefined) {
          const toolTimes = stored?.metadata?.toolTimes;
          chunk = {
            ...chunk,
            messageMetadata: {
              ...chunk.messageMetadata,
              createdAt: stored?.metadata?.createdAt ?? (yield* Clock.currentTimeMillis),
              ...(toolTimes === undefined ? {} : { toolTimes }),
            },
          };
          if (toolTimes !== undefined) rt.toolTimes.set(messageId, toolTimes);
        }
        const parentToolUseId =
          chunk.type === "start" ? chunk.messageMetadata?.parentToolUseId : undefined;
        inFlight = {
          messageId,
          commandHost: rt.commandHost,
          turnId: rt.turn?.id,
          accumulator: new MessageAccumulator(messageId),
          imageSources: new Set(),
          imageReads: new Map(),
          items: [],
          retainedToolOutput: false,
          parentToolUseId,
          nested: parentToolUseId !== undefined,
          finished: false,
          settled: false,
          nextPersistAt: 0,
          unsaved: false,
          ...(stored === undefined ? {} : { stored: storedReply(stored) }),
        };
        rt.open.set(messageId, inFlight);
        if (stored !== undefined) {
          const rev = (yield* store.feedRevision(rt.threadId))?.rev ?? 0;
          yield* publishFeed(rt, { type: "message", message: { ...stored, parts: [] }, rev });
        }
        if (rt.turn !== undefined && !inFlight.nested) rt.turn.reply = messageId;
      }
      yield* rememberCommandResult(rt, inFlight, chunk);
      const completed = inFlight.accumulator.apply(chunk);
      if (chunk.type === "finish" || chunk.type === "abort") inFlight.finished = true;
      const folded = inFlight.accumulator;
      yield* noteOutput(rt, chunk, (id) => folded.toolPart(id));
      if (fullerCopy(rt, inFlight) !== undefined) {
        inFlight.unsaved = false;
      } else if (completed && (inFlight.finished || performance.now() >= inFlight.nextPersistAt)) {
        const started = performance.now();
        yield* persist(rt, inFlight);
        const tookMs = performance.now() - started;
        inFlight.unsaved = false;
        inFlight.nextPersistAt =
          tookMs < SLOW_PERSIST_MS ? 0 : performance.now() + tookMs * PERSIST_SPACING;
      } else if (completed) {
        inFlight.unsaved = true;
      }
      if (chunk.type === "tool-output-available" && chunk.preliminary === true)
        inFlight.retainedToolOutput = true;
      if (
        inFlight.retainedToolOutput &&
        (chunk.type === "tool-output-available" ||
          chunk.type === "tool-output-error" ||
          chunk.type === "tool-output-denied")
      ) {
        for (let i = inFlight.items.length - 1; i >= 0; i--) {
          const previous = inFlight.items[i]!;
          const event = previous.event;
          if (
            event.type === "chunk" &&
            event.chunk.type === "tool-output-available" &&
            event.chunk.preliminary === true &&
            event.chunk.toolCallId === chunk.toolCallId
          )
            inFlight.items.splice(i, 1);
          else if (event.type === "chunk" && event.chunk.type === "finish") {
            const metadata = event.chunk.messageMetadata;
            if (metadata === undefined) inFlight.items.splice(i, 1);
            else
              inFlight.items[i] = {
                ...previous,
                event: {
                  type: "chunk",
                  messageId,
                  chunk: { type: "message-metadata", messageMetadata: metadata },
                },
              };
          }
        }
      }
      let replayChunk = chunk;
      if (inFlight.retainedToolOutput && chunk.type === "finish") {
        for (let i = inFlight.items.length - 1; i >= 0; i--) {
          const event = inFlight.items[i]!.event;
          if (
            event.type === "chunk" &&
            (event.chunk.type === "finish" || event.chunk.type === "message-metadata")
          )
            inFlight.items.splice(i, 1);
        }
        const metadata = inFlight.accumulator.snapshot().metadata;
        replayChunk = {
          ...chunk,
          ...(metadata === undefined ? {} : { messageMetadata: metadata }),
        };
      }
      const published = yield* publishFeed(rt, { type: "chunk", messageId, chunk });
      const merged = mergedDelta(inFlight.items.at(-1), replayChunk);
      if (merged !== undefined) {
        inFlight.items[inFlight.items.length - 1] = {
          ...published,
          event: { type: "chunk", messageId, chunk: merged },
        };
      } else {
        inFlight.items.push(
          replayChunk === chunk
            ? published
            : { ...published, event: { type: "chunk", messageId, chunk: replayChunk } },
        );
      }
      if (
        inFlight.retainedToolOutput &&
        !inFlight.nested &&
        (chunk.type === "finish" || chunk.type === "abort") &&
        inFlight.accumulator.preliminaryTools().length === 0
      ) {
        yield* rememberClosedLane(rt, inFlight);
        rt.open.delete(messageId);
        closeIn(rt, messageId);
      }
    });

  const storedReplies = makeStoredReplies({ store, persist, publishFeed, takeChunk });
  const { restoreCards, keepStoredLocked, appendCard } = storedReplies;

  const flushUnsaved = (rt: Runtime) =>
    feedLocked(
      rt,
      Effect.gen(function* () {
        for (const inFlight of rt.open.values()) {
          if (!inFlight.unsaved || fullerCopy(rt, inFlight) !== undefined) continue;
          yield* persist(rt, inFlight);
          inFlight.unsaved = false;
        }
      }),
    );

  const appendChunk = (rt: Runtime, messageId: MessageId, chunk: GramUIMessageChunk) =>
    feedLocked(rt, appendChunkLocked(rt, messageId, chunk));

  const appendDataPart = (rt: Runtime, chunk: GramUIMessageChunk, own = true) =>
    Effect.gen(function* () {
      const reply = openReply(rt);
      if (reply !== undefined) {
        yield* own ? appendCard(rt, reply, chunk) : appendChunk(rt, reply.messageId, chunk);
        return reply.messageId;
      }
      const ahead = storedAhead(rt);
      if (ahead !== undefined && !own) return ahead;
      const stored = ahead && (yield* store.getMessage(rt.threadId, ahead));
      if (ahead !== undefined && stored) {
        yield* publishMessage(rt, withCard(stored, chunk), rt.turn?.id);
        yield* noteOutput(rt, chunk, () => undefined);
        return ahead;
      }
      const messageId = MessageId.make(`${DATA_MESSAGE_PREFIX}${randomUUID()}`);
      const accumulator = new MessageAccumulator(messageId);
      const createdAt = yield* Clock.currentTimeMillis;
      accumulator.apply({ type: "start", messageId, messageMetadata: { createdAt } });
      accumulator.apply(chunk);
      yield* publishMessage(rt, accumulator.snapshot());
      yield* noteOutput(rt, chunk, () => undefined);
      return messageId;
    });

  const persistClosed = (rt: Runtime, inFlight: InFlight) =>
    Effect.gen(function* () {
      const rev = yield* persist(rt, inFlight, true);
      if (inFlight.stands !== true) return;
      const message = inFlight.accumulator.snapshot();
      yield* publishFeed(rt, { type: "message", message, rev });
    });

  const closeOpenMessages = (rt: Runtime) =>
    feedLocked(
      rt,
      Effect.gen(function* () {
        yield* keepStoredLocked(rt);
        for (const inFlight of rt.open.values()) {
          if (!inFlight.finished && !inFlight.nested) {
            yield* appendChunkLocked(rt, inFlight.messageId, { type: "finish" });
            rt.toolTimes.delete(inFlight.messageId);
          }
          yield* persistClosed(rt, inFlight);
          inFlight.unsaved = false;
          if (inFlight.finished && inFlight.accumulator.preliminaryTools().length === 0) {
            yield* rememberClosedLane(rt, inFlight);
            rt.open.delete(inFlight.messageId);
          }
        }
      }),
    );

  const stampTurnEnd = (
    rt: Runtime,
    messageId: MessageId,
    turnEnd: TurnEnd,
    usage?: UsageSummary,
  ) =>
    feedLocked(
      rt,
      Effect.gen(function* () {
        const stamp = { turnEnd, ...(usage === undefined ? {} : { usage }) };
        const held = rt.open.get(messageId);
        if (held !== undefined) {
          held.accumulator.apply({ type: "message-metadata", messageMetadata: stamp });
          const index = held.items.findLastIndex(
            ({ event }) => event.type === "chunk" && event.chunk.type === "finish",
          );
          const finish = held.items[index];
          if (finish?.event.type === "chunk" && finish.event.chunk.type === "finish") {
            const chunk = finish.event.chunk;
            const messageMetadata = { ...chunk.messageMetadata, ...stamp };
            const event = { ...finish.event, chunk: { ...chunk, messageMetadata } };
            held.items[index] = { ...finish, event };
          }
        }
        const reply = yield* store.getMessage(rt.threadId, messageId);
        if (reply === undefined) return;
        const message = { ...reply, metadata: { ...reply.metadata, ...stamp } };
        const rev = yield* store.upsertMessage(rt.threadId, message);
        yield* publishFeed(rt, { type: "message", message, rev });
        yield* settled(rt, messageId);
      }),
    );

  const closeLanes = (rt: Runtime) =>
    feedLocked(
      rt,
      Effect.gen(function* () {
        yield* keepStoredLocked(rt);
        for (const inFlight of rt.open.values()) {
          if (!inFlight.nested) continue;
          if (!inFlight.finished) {
            yield* appendChunkLocked(rt, inFlight.messageId, { type: "finish" });
          }
          yield* persistClosed(rt, inFlight);
          inFlight.unsaved = false;
          yield* rememberClosedLane(rt, inFlight);
          rt.open.delete(inFlight.messageId);
        }
      }),
    );

  return {
    publishMessage,
    replaceFeed,
    withdrawMessage,
    appendChunkLocked,
    flushUnsaved,
    storedReplies,
    appendChunk,
    appendDataPart,
    closeOpenMessages,
    stampTurnEnd,
    closeLanes,
  };
};

/** What `makeFeedWriter` gives the rest of `ThreadRuntimes`. */
export type FeedWriter = ReturnType<typeof makeFeedWriter>;

/** What the feed's `ThreadRuntimes` methods read beside the stored transcript. */
export interface FeedMethodsDeps {
  readonly store: ThreadStoreShape;
  readonly runtimes: ReadonlyMap<ThreadId, Runtime>;
  readonly getRuntime: GetRuntime;
  readonly storedReplies: Pick<StoredReplies, "appendCard">;
  readonly appendDataPart: FeedWriter["appendDataPart"];
  readonly publishMessage: FeedWriter["publishMessage"];
}

/** The `ThreadRuntimes` methods that read a thread's transcript or add to it. */
export const makeFeedMethods = ({
  store,
  runtimes,
  getRuntime,
  storedReplies,
  appendDataPart,
  publishMessage,
}: FeedMethodsDeps): Pick<
  ThreadRuntimesShape,
  | "emitChunk"
  | "whileIdle"
  | "updateDataPart"
  | "replay"
  | "liveMessages"
  | "history"
  | "toolOutputs"
  | "watchToolOutput"
  | "commandThreadsOn"
> => {
  const partsOf = (threadId: ThreadId, messageId: MessageId) =>
    Effect.gen(function* () {
      const open = runtimes.get(threadId)?.open.get(messageId);
      if (open !== undefined) return (id: string) => open.accumulator.toolPart(id);
      const stored = yield* store.getMessage(threadId, messageId);
      const parts = new Map<string, Readonly<Record<string, unknown>>>();
      for (const part of stored?.parts ?? [])
        if ("toolCallId" in part) parts.set(part.toolCallId, { ...part });
      return (id: string) => parts.get(id);
    });

  return {
    emitChunk: (threadId, chunk) =>
      getRuntime(threadId).pipe(Effect.flatMap((rt) => locked(rt, appendDataPart(rt, chunk)))),
    whileIdle: (threadId, effect, receipt) =>
      Effect.gen(function* () {
        const rt = yield* getRuntime(threadId);
        return yield* locked(
          rt,
          Effect.gen(function* () {
            const busy =
              rt.closing ||
              rt.reserved ||
              rt.reopening ||
              rt.reopenOnIdle ||
              rt.agentRunning ||
              rt.launch !== undefined ||
              rt.deliveries.size > 0 ||
              !atRest(rt, true) ||
              (yield* store.listRequests(threadId)).length > 0;
            if (busy) {
              return yield* new InvalidState({
                message: "the thread is working, so its worktree was left alone",
                threadId,
                status: rt.status,
              });
            }
            const result = yield* effect;
            const chunk = receipt?.(result);
            if (chunk !== undefined) yield* appendDataPart(rt, chunk);
            return result;
          }),
        );
      }),
    updateDataPart: (threadId, messageId, chunk) =>
      Effect.gen(function* () {
        const rt = yield* getRuntime(threadId);
        yield* locked(
          rt,
          Effect.gen(function* () {
            const open = rt.open.get(MessageId.make(messageId));
            if (open !== undefined) return yield* storedReplies.appendCard(rt, open, chunk);
            const message = yield* store.getMessage(threadId, messageId);
            if (message !== undefined) yield* publishMessage(rt, withDataPart(message, chunk));
          }),
        );
      }),
    replay: (threadId, afterRev, from) =>
      Effect.gen(function* () {
        const rt = yield* getRuntime(threadId);
        return yield* feedLocked(
          rt,
          Effect.gen(function* () {
            const revision = yield* store.feedRevision(threadId);
            const since =
              afterRev !== undefined &&
              revision !== undefined &&
              afterRev >= revision.resetRev &&
              afterRev <= revision.rev
                ? yield* store.messagesSince(threadId, afterRev, RESUME_MAX_MESSAGES, from)
                : undefined;
            const recent =
              since === undefined
                ? yield* store.recentMessages(threadId, FEED_WINDOW_TURNS)
                : undefined;
            const messages = since ?? recent!.messages;
            return {
              messages: reservePlacesAboveSteers(messages, rt.open),
              ...(since === undefined ? {} : { resumed: true }),
              ...(recent?.earlier === true ? { earlier: true } : {}),
              inFlight: [...rt.open.values()]
                .flatMap((inFlight) => inFlight.items)
                .toSorted((a, b) => a.seq - b.seq),
              lastSeq: rt.seq,
              rev: revision?.rev ?? 0,
            };
          }),
        );
      }),
    commandThreadsOn: (host, since) =>
      Effect.sync(() => commandThreadsOn(runtimes.values(), host, since)),
    liveMessages: (threadId) =>
      Effect.sync(() => {
        const rt = runtimes.get(threadId);
        return rt === undefined
          ? []
          : [...rt.open.values()].map((inFlight) => inFlight.accumulator.snapshot());
      }),
    history: (threadId, before) =>
      getRuntime(threadId).pipe(
        Effect.andThen(store.recentMessages(threadId, FEED_WINDOW_TURNS, before)),
      ),
    toolOutputs: (threadId, calls) =>
      Effect.gen(function* () {
        yield* getRuntime(threadId);
        const byMessage = Map.groupBy(calls, (call) => call.messageId);
        const outputs: Array<ToolOutput> = [];
        for (const [messageId, named] of byMessage) {
          const partOf = yield* partsOf(threadId, messageId);
          for (const { toolCallId } of named) {
            const part = partOf(toolCallId);
            outputs.push({
              messageId,
              toolCallId,
              ...(part?.["output"] === undefined ? {} : { output: part["output"] }),
              ...(typeof part?.["errorText"] === "string" ? { errorText: part["errorText"] } : {}),
            });
          }
        }
        return outputs;
      }),
    watchToolOutput: (threadId, { messageId, toolCallId }) =>
      Stream.callback<ToolOutputEvent, ThreadNotFound>((queue) =>
        Effect.gen(function* () {
          yield* getRuntime(threadId);
          let sent: unknown;
          for (;;) {
            const part = (yield* partsOf(threadId, messageId))(toolCallId);
            const over =
              part === undefined ||
              part["state"] === "output-error" ||
              part["state"] === "output-denied" ||
              (part["state"] === "output-available" && part["preliminary"] !== true);
            if (over) break;
            const output = part["output"];
            if (output !== undefined && output !== sent) {
              yield* Queue.offer(queue, toolOutputEvent(sent, output));
              sent = output;
            }
            if (runtimes.get(threadId)?.open.has(messageId) !== true) break;
            yield* Effect.sleep(TOOL_OUTPUT_EVERY);
          }
          yield* Queue.end(queue);
        }).pipe(Effect.catchCause((cause) => Queue.failCause(queue, cause))),
      ),
  };
};

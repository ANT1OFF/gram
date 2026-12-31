import {
  HELPER_RESOLVE_UNDO_MS,
  MAX_OPEN_WAITS,
  NotFound,
  samePr,
  WaitId,
  waitData,
  waitContentOf,
  waitIsFor,
  waitPrOf,
  withWaitChange,
  type MessageId,
  type GramUIMessageChunk,
  type ThreadId,
  type ThreadNotFound,
  type WaitItem,
  type WaitKind,
  type WaitListState,
  type WaitSource,
  waitNoteText,
} from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { randomUUID } from "node:crypto";
import { ActingPerson } from "../embedding/person.ts";
import { EventHub } from "../events/event-hub.ts";
import { makeWaitChangers } from "./changers.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import type { WaitResolution } from "../persistence/wait-resolution.ts";
import { TurnAnswers } from "../runtime/turn-answers.ts";

/** What an item is made of, as whoever adds it writes it; plain and within limits already. */
export interface WaitDraft {
  readonly kind: WaitKind;
  readonly title: string;
  readonly body?: string | undefined;
  readonly copy?: string | undefined;
  readonly link?: string | undefined;
  /** Whether it goes on waiting after its pull request is merged; absent keeps what it said. */
  readonly keepAfterMerge?: boolean | undefined;
  /** An open item of the thread to update in place rather than add one. */
  readonly id?: WaitId | undefined;
  /**
   * The message to anchor to, as the user's "Add to Waiting on you" names it: the chip lands in it
   * rather than in the reply streaming now.
   */
  readonly anchor?: MessageId | undefined;
}

interface WaitTranscript {
  emitChunk(
    threadId: ThreadId,
    chunk: GramUIMessageChunk,
  ): Effect.Effect<MessageId, ThreadNotFound>;
  updateDataPart(
    threadId: ThreadId,
    messageId: string,
    chunk: GramUIMessageChunk,
  ): Effect.Effect<void, ThreadNotFound>;
}

class WaitsFull extends Data.TaggedError("WaitsFull")<{ readonly open: number }> {}

interface WaitPut {
  readonly item: WaitItem;
  readonly previous?: WaitItem | undefined;
  readonly open: number;
}

/** An item as `list_waits` reads it. */
export interface ListedWait {
  readonly item: WaitItem;
  readonly others: boolean;
}

export interface ThreadWaitsShape {
  /** The thread's open items, oldest first. */
  open(threadId: ThreadId): Effect.Effect<ReadonlyArray<WaitItem>>;
  /** What the helper resolved within `HELPER_RESOLVE_UNDO_MS`, newest first. */
  helperResolved(threadId: ThreadId): Effect.Effect<ReadonlyArray<WaitItem>>;
  /**
   * Adds an item, or updates the open one `draft.id` names, anchored where its chip lands: the
   * message `draft.anchor` names, else the reply streaming now, or a message of its own. An update
   * that lands elsewhere marks the chip it left `revised`. Refuses a new item past `MAX_OPEN_WAITS`
   * before anything is drawn, and an `id` that names no open item. What the agent writes is no news
   * to it; what another `source` writes goes in its next note. A new item waits on a person where
   * the server knows one (`WaitItem.person`): the one this call is made for when the user adds it,
   * else whoever typed the thread's latest message. An update leaves that as it was, and records
   * what the item said before in its `history`. `editor` is the thread that updates it when another
   * than its own, its orchestrator: such an update stays in place, restyling the chip where it is,
   * is news to the item's own agent, and only updates (`draft.id`). An agent's review of a pull
   * request that waits already updates that item too, so the user is asked for one thing once.
   */
  put(
    threadId: ThreadId,
    draft: WaitDraft,
    source: WaitSource,
    editor?: ThreadId,
  ): Effect.Effect<WaitPut, WaitsFull | NotFound | ThreadNotFound>;
  /**
   * Resolves an item, done, dismissed or withdrawn as `resolution.ending` says, or with `undefined`
   * reopens it, restyling its chip, and answers it as it then is with whether this call changed it:
   * resolving one already resolved keeps the first resolution.
   * Reopening is refused while `MAX_OPEN_WAITS` are open, as adding one is. With `revision`, an item
   * revised since (`waitRevision`) is left as it is: the resolver read another version of it.
   * A deleted item is left as it is too. With `person`, a person's own Done, Dismiss or Undo, an
   * item that waits on someone else (`waitIsFor`) is refused as not found: a person settles only
   * their own items and the ones for anyone, wherever they read its id. `changing` runs once this
   * call changed the item, under the write lock, before anyone hears of it.
   */
  resolve(
    threadId: ThreadId,
    id: WaitId,
    resolution: WaitResolution | undefined,
    revision?: number,
    person?: string,
    changing?: Effect.Effect<void>,
  ): Effect.Effect<{ readonly item: WaitItem; readonly changed: boolean }, NotFound | WaitsFull>;
  /** Keeps what Gram saw of the open item's pull request (`WaitItem.prSeen`). No news to anyone. */
  notePr(
    threadId: ThreadId,
    id: WaitId,
    seen: NonNullable<WaitItem["prSeen"]>,
  ): Effect.Effect<void, NotFound>;
  /**
   * Deletes an item: resolves it as withdrawn when it is open, then keeps it only as the record of
   * what it was (`WaitItem.deletedAt`, a `deleted` change in its `history`), out of every list.
   * Answers it with whether this call changed it: one already deleted stays as it was.
   */
  remove(
    threadId: ThreadId,
    id: WaitId,
    change: {
      readonly by: WaitResolution["by"];
      readonly at: number;
      readonly thread?: ThreadId | undefined;
      readonly note?: string | undefined;
    },
  ): Effect.Effect<{ readonly item: WaitItem; readonly changed: boolean }, NotFound>;
  /**
   * The note for the next message the agent reads (`waitNoteText`), which `ActingPerson` wrote, and the items it tells of;
   * `undefined` with no news. Leaves out what `pending` already tells, as it was then. Records nothing: `heard` does, once the agent has the
   * message.
   */
  draftNote(
    threadId: ThreadId,
    pending: ReadonlyArray<WaitItem>,
  ): Effect.Effect<
    | {
        readonly note: string;
        readonly news: ReadonlyArray<WaitItem>;
        /** Whose changes the note tells of (`makeWaitChangers`). */
        readonly by: ReadonlySet<string | undefined>;
      }
    | undefined
  >;
  /** Records that the agent heard of `items` as they were in the note it took. */
  heard(threadId: ThreadId, items: ReadonlyArray<WaitItem>): Effect.Effect<void>;
  /**
   * A message's note carries `items`: none is owed a wake any more (`ThreadStore.listWaitWakes`),
   * even before the agent has taken the message. Answers those that were.
   */
  carried(
    threadId: ThreadId,
    items: ReadonlyArray<WaitItem>,
  ): Effect.Effect<ReadonlyArray<WaitItem>>;
  /**
   * The message `carried` answered `items` for didn't reach the agent: each still unheard and as it
   * was is owed its wake again, due now. Arms nothing: what didn't reach the agent is sent again
   * (a queued input, a delivery's retry), and carries the note or the wake then.
   */
  uncarried(threadId: ThreadId, items: ReadonlyArray<WaitItem>): Effect.Effect<void>;
  /**
   * The thread's items, open or `all`, for `list_waits`, each with whether someone who may not be
   * the user of `reader` had a hand in it. The agent has heard of those it answers, and whoever
   * changed what was news to it counts as heard in its turn (`TurnAnswers`), unless `reader` is
   * another thread, its orchestrator.
   */
  listForAgent(
    threadId: ThreadId,
    which: WaitListState | "deleted",
    reader?: ThreadId,
  ): Effect.Effect<ReadonlyArray<ListedWait>>;
  /** Late-bound by the runtimes, which depend on this service. */
  bindTranscript(transcript: WaitTranscript): Effect.Effect<void>;
  /**
   * Runs `effect`, a `put` or `resolve`, on a fiber of its own, for a caller that holds the
   * thread's runtime lock: drawing the item's chip in the transcript takes it.
   */
  aside(effect: Effect.Effect<void>): Effect.Effect<void>;
}

/** Which version of an item this is: any change to it, Done and Undo included, moves it on. */
export const waitRevision = (item: Pick<WaitItem, "revision">): number => item.revision ?? 0;

const versionOf = (item: WaitItem): string =>
  `${item.id}:${waitRevision(item)}:${item.resolvedAt ?? ""}`;

const newWaitId = (): WaitId => Schema.decodeSync(WaitId)(`w-${randomUUID().slice(0, 8)}`);

const waitChunk = (item: WaitItem, state?: "revised"): GramUIMessageChunk => ({
  type: "data-wait",
  id: item.id,
  data: waitData(item, state),
});

/**
 * The one writer of `wait_items`: every change is stored and then
 * published as the thread's open items in full (`thread.waits`), one at a time, so the last event a
 * client sees is the last write. The hub gives each signed-in person's connections their own of
 * them (`waitsFor`).
 */
export class ThreadWaits extends Context.Service<ThreadWaits, ThreadWaitsShape>()(
  "@gram/server/ThreadWaits",
) {
  static readonly layer: Layer.Layer<ThreadWaits, never, ThreadStore | EventHub> = Layer.effect(
    ThreadWaits,
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const hub = yield* EventHub;
      const writes = yield* Semaphore.make(1);
      const changers = makeWaitChangers();
      const authorsOf = (
        threadId: ThreadId,
        by: WaitResolution["by"],
        otherThread: ThreadId | undefined,
      ): Effect.Effect<ReadonlyArray<string | undefined>> => {
        if (by === "user") return Effect.map(ActingPerson, (person) => [person]);
        if (by === "helper") return Effect.map(store.lastSender(threadId), (person) => [person]);
        if (by === "gram") return Effect.succeed([undefined]);
        return Effect.succeed(otherThread === undefined ? [] : [undefined]);
      };

      const countNewsInTurn = (threadId: ThreadId, items: ReadonlyArray<Pick<WaitItem, "id">>) =>
        Effect.gen(function* () {
          const ids = new Set(items.map((item) => item.id));
          const news = (yield* store.listWaitNews(threadId)).filter((item) => ids.has(item.id));
          const turn = news.length === 0 ? undefined : yield* store.lastTurn(threadId);
          if (turn !== undefined) {
            const answers = yield* TurnAnswers;
            const people = news.flatMap((item) => [...changers.of(threadId, item)]);
            for (const person of people) answers.note(turn.id, person);
            yield* store.addThreadWords(threadId, { people });
          }
          return new Set(news.map((item) => item.id));
        });

      const noteBeforeStoring = (
        threadId: ThreadId,
        id: WaitId,
        by: WaitResolution["by"],
        otherThread: ThreadId | undefined,
      ) =>
        Effect.gen(function* () {
          const authors = yield* authorsOf(threadId, by, otherThread);
          if (authors.length === 0) yield* countNewsInTurn(threadId, [{ id }]);
          for (const person of authors) changers.changed(threadId, id, person);
        });
      const asides = yield* FiberSet.make<void>();
      let transcript: WaitTranscript | undefined;

      const restyle = (threadId: ThreadId, item: WaitItem, state?: "revised") =>
        item.messageId === undefined || transcript === undefined
          ? Effect.void
          : transcript
              .updateDataPart(threadId, item.messageId, waitChunk(item, state))
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("couldn't restyle a Waiting on you chip").pipe(
                    Effect.annotateLogs({ threadId, waitId: item.id, cause: Cause.pretty(cause) }),
                  ),
                ),
              );

      const helperResolved = (threadId: ThreadId) =>
        Effect.map(
          Effect.suspend(() =>
            store.listResolvedWaits(threadId, Date.now() - HELPER_RESOLVE_UNDO_MS),
          ),
          (resolved) =>
            resolved
              .filter((item) => item.resolvedBy === "helper")
              .toSorted((a, b) => (b.resolvedAt ?? 0) - (a.resolvedAt ?? 0)),
        );

      const publish = (threadId: ThreadId) =>
        Effect.gen(function* () {
          const waits = yield* store.listWaits(threadId);
          const resolved = yield* helperResolved(threadId);
          yield* hub.publish({
            type: "thread.waits",
            threadId,
            waits,
            ...(resolved.length === 0 ? {} : { helperResolved: resolved }),
          });
        });

      return ThreadWaits.of({
        open: (threadId) => store.listWaits(threadId),
        helperResolved,
        put: (threadId, draft, source, editor) =>
          writes.withPermits(1)(
            Effect.gen(function* () {
              const open = yield* store.listWaits(threadId);
              const asksFor =
                source === "agent" && draft.kind === "review" ? waitPrOf(draft) : undefined;
              const previous = open.find((item) => {
                if (draft.id !== undefined) return item.id === draft.id;
                const pr =
                  asksFor === undefined || item.kind !== "review" ? undefined : waitPrOf(item);
                return pr !== undefined && samePr(pr, asksFor!);
              });
              if ((draft.id !== undefined || editor !== undefined) && previous === undefined) {
                return yield* new NotFound({
                  entity: "wait",
                  id: draft.id ?? "",
                  message: `no open item ${draft.id ?? ""} in this thread`,
                });
              }
              const kept = open.length;
              const adds = previous === undefined;
              if (adds && kept >= MAX_OPEN_WAITS) return yield* new WaitsFull({ open: kept });
              const now = Date.now();
              const person =
                previous !== undefined
                  ? previous.person
                  : source === "user"
                    ? yield* ActingPerson
                    : yield* store.lastSender(threadId);
              const keep =
                draft.keepAfterMerge ??
                (previous?.link === draft.link && previous?.keepAfterMerge === true);
              const pr = previous === undefined ? undefined : waitPrOf(previous);
              const nextPr = waitPrOf(draft);
              const drawn: WaitItem = {
                id: previous?.id ?? newWaitId(),
                kind: draft.kind,
                title: draft.title,
                ...(draft.body === undefined ? {} : { body: draft.body }),
                ...(draft.copy === undefined ? {} : { copy: draft.copy }),
                ...(draft.link === undefined ? {} : { link: draft.link }),
                ...(keep ? { keepAfterMerge: true as const } : {}),
                ...(previous?.prSeen !== undefined &&
                pr !== undefined &&
                nextPr !== undefined &&
                samePr(pr, nextPr)
                  ? { prSeen: previous.prSeen }
                  : {}),
                source: previous?.source ?? source,
                createdAt: previous?.createdAt ?? now,
                ...(previous === undefined
                  ? {}
                  : { updatedAt: now, revision: waitRevision(previous) + 1 }),
                ...(previous?.reopened === undefined ? {} : { reopened: previous.reopened }),
                ...(person === undefined ? {} : { person }),
                ...(previous === undefined
                  ? {}
                  : {
                      history: withWaitChange(previous.history, {
                        at: now,
                        by: source,
                        ...(editor === undefined ? {} : { thread: editor }),
                        change: "edited",
                        from: waitContentOf(previous),
                      }),
                    }),
              };
              const inPlace = editor !== undefined ? previous?.messageId : draft.anchor;
              const messageId =
                inPlace !== undefined || editor !== undefined
                  ? inPlace
                  : transcript === undefined
                    ? undefined
                    : yield* transcript.emitChunk(threadId, waitChunk(drawn));
              const item: WaitItem = {
                ...drawn,
                ...(messageId === undefined ? {} : { messageId }),
              };
              if (adds) {
                changers.added(threadId, item.id, yield* authorsOf(threadId, source, editor));
              } else {
                yield* noteBeforeStoring(threadId, item.id, source, editor);
              }
              yield* store.putWait(
                threadId,
                item,
                source === "agent" && editor === undefined ? now : undefined,
              );
              if (inPlace !== undefined) yield* restyle(threadId, item);
              yield* publish(threadId);
              if (previous?.messageId !== undefined && previous.messageId !== item.messageId) {
                yield* restyle(threadId, previous, "revised");
              }
              return {
                item,
                previous,
                open: kept + (adds ? 1 : 0),
              } satisfies WaitPut;
            }),
          ),
        resolve: (threadId, id, resolution, revision, person, changing) =>
          writes.withPermits(1)(
            Effect.gen(function* () {
              const before = yield* store.getWait(threadId, id);
              if (person !== undefined && !waitIsFor(before, person))
                return yield* new NotFound({
                  entity: "wait",
                  id,
                  message: `no item ${id} waits on you in this thread`,
                });
              if (
                before.deletedAt !== undefined ||
                (revision !== undefined && waitRevision(before) !== revision)
              ) {
                return { item: before, changed: false };
              }
              if (resolution === undefined && before.resolvedAt !== undefined) {
                const open = (yield* store.listWaits(threadId)).length;
                if (open >= MAX_OPEN_WAITS) return yield* new WaitsFull({ open });
              }
              const by = resolution?.by ?? "user";
              const changed = (before.resolvedAt === undefined) === (resolution !== undefined);
              const agentHearsOfIt = by === "agent" && resolution?.thread === undefined;
              if (changed || agentHearsOfIt) {
                yield* noteBeforeStoring(threadId, id, by, resolution?.thread);
              }
              const item = yield* store.resolveWait(threadId, id, resolution);
              if (changed) {
                if (changing !== undefined) yield* changing;
                yield* publish(threadId);
                yield* restyle(threadId, item);
              }
              return { item, changed };
            }),
          ),
        notePr: (threadId, id, seen) =>
          writes.withPermits(1)(
            Effect.gen(function* () {
              const item = yield* store.getWait(threadId, id);
              if (item.resolvedAt !== undefined || item.prSeen === seen) return;
              yield* store.replaceWait(threadId, { ...item, prSeen: seen });
            }),
          ),
        remove: (threadId, id, change) =>
          writes.withPermits(1)(
            Effect.gen(function* () {
              const before = yield* store.getWait(threadId, id);
              if (before.deletedAt !== undefined) return { item: before, changed: false };
              yield* noteBeforeStoring(threadId, id, change.by, change.thread);
              const resolved =
                before.resolvedAt === undefined
                  ? yield* store.resolveWait(threadId, id, {
                      by: change.by,
                      at: change.at,
                      ending: "withdrawn",
                      ...(change.thread === undefined ? {} : { thread: change.thread }),
                      ...(change.note === undefined ? {} : { note: change.note }),
                    })
                  : before;
              const item: WaitItem = {
                ...resolved,
                deletedAt: change.at,
                revision: waitRevision(resolved) + 1,
                history: withWaitChange(resolved.history, {
                  at: change.at,
                  by: change.by,
                  ...(change.thread === undefined ? {} : { thread: change.thread }),
                  change: "deleted",
                }),
              };
              yield* store.replaceWait(threadId, item);
              yield* publish(threadId);
              yield* restyle(threadId, item);
              return { item, changed: true };
            }),
          ),
        draftNote: (threadId, pending) =>
          Effect.gen(function* () {
            const told = new Set(pending.map(versionOf));
            const openBeforeNews = yield* store.listWaits(threadId);
            const news = (yield* store.listWaitNews(threadId)).filter(
              (item) => !told.has(versionOf(item)),
            );
            const writer = yield* ActingPerson;
            const by = news.map((item) => ({ item, people: changers.of(threadId, item) }));
            const others = by.filter(({ people }) => [...people].some((each) => each !== writer));
            const note = waitNoteText(
              news,
              openBeforeNews,
              new Set(others.map(({ item }) => item.id)),
            );
            return note === undefined
              ? undefined
              : { note, news, by: new Set(by.flatMap(({ people }) => [...people])) };
          }),
        heard: (threadId, items) => store.markWaitsTold(threadId, items, Date.now()),
        carried: (threadId, items) =>
          Effect.map(
            store.clearWaitWakes(
              threadId,
              items.map((item) => item.id),
            ),
            (cleared) => items.filter((item) => cleared.includes(item.id)),
          ),
        uncarried: (threadId, items) =>
          items.length === 0
            ? Effect.void
            : Effect.suspend(() => store.restoreWaitWakes(threadId, items, Date.now())),
        listForAgent: (threadId, which, reader = threadId) =>
          Effect.gen(function* () {
            const items = yield* store.listWaits(threadId, which);
            const user = yield* store.lastSender(reader);
            const listed = items.map((item) => ({
              item,
              others: [...changers.of(threadId, item)].some((each) => each !== user),
            }));
            if (reader !== threadId) return listed;
            const news = yield* countNewsInTurn(threadId, items);
            yield* store.markWaitsTold(
              threadId,
              items.filter((item) => news.has(item.id)),
              Date.now(),
            );
            return listed;
          }),
        bindTranscript: (bound) =>
          Effect.sync(() => {
            transcript = bound;
          }),
        aside: (effect) => FiberSet.run(asides, effect).pipe(Effect.asVoid),
      });
    }),
  );
}

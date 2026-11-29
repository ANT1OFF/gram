import {
  type ConversationRef,
  CONVERSATIONS_PER_THREAD_MAX,
  CONVERSATION_REPLY_MAX,
  embeddingOn,
  InvalidState,
  type OwnedConversation,
  type Thread,
  type ThreadId,
} from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { createHash } from "node:crypto";
import { ServerConfig } from "../config.ts";
import { EventHub, isThreadRemoved } from "../events/event-hub.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { DAY_MS } from "../zone-time.ts";
import { EventSink } from "./event-sink.ts";
import { keepReplyFiles, type ReplyFile } from "./reply-files.ts";

/** What a reply hears where the server has no host to send it to. */
export const NO_HOST = "This server sends no replies: it has no embedding host's event sink.";

const refuse = (message: string) => new InvalidState({ message });
const CONVERSATION_IDLE_MS = 30 * DAY_MS;

export interface ConversationsShape {
  /** Whether replies can go anywhere: hosted features on and an event sink configured. */
  readonly on: Effect.Effect<boolean>;
  /**
   * The host sent `threadId` a message from `conversation`: the thread owns it now, unless another
   * open thread does. Answers the owner.
   */
  readonly arrive: (threadId: ThreadId, conversation: ConversationRef) => Effect.Effect<ThreadId>;
  /**
   * Like `arrive`, but the host says `threadId` answers the conversation now: one another thread
   * owns moves to it, and that thread's `reply` there is refused from then on. Only the embedding
   * host's own message asks for this (`claimConversation`); the host routes its conversations and
   * knows which thread answers each. A full thread must have an idle conversation it can release.
   * Answers the owner.
   */
  readonly claim: (threadId: ThreadId, conversation: ConversationRef) => Effect.Effect<ThreadId>;
  /** The open thread that owns conversation `id`, if one does. */
  readonly ownerOf: (id: string) => Effect.Effect<Thread | undefined>;
  /**
   * Moves the conversations `ids` from `from`, which must own each, to `to`. Refused, with
   * nothing moved, when `from` owns one of them not, or `to` would own too many.
   */
  readonly hand: (
    from: ThreadId,
    to: ThreadId,
    ids: ReadonlyArray<string>,
  ) => Effect.Effect<void, InvalidState>;
  /**
   * Sends `text`, and `files` with it, to conversation `id` through the host, as `threadId`, which
   * must own it. `key` makes the reply's id, so a call sent again is one reply. The files are kept
   * for the host to read back by the reply's id (`/embed/v1/conversation-files`).
   */
  readonly reply: (
    threadId: ThreadId,
    id: string,
    text: string,
    key: string,
    files?: ReadonlyArray<ReplyFile>,
  ) => Effect.Effect<{ readonly id: string; readonly kept: ReadonlyArray<string> }, InvalidState>;
}

const owns = (thread: Pick<Thread, "conversations">, id: string) =>
  (thread.conversations ?? []).some((each) => each.id === id);

const oldestIdle = (list: ReadonlyArray<OwnedConversation>, cutoff: number) => {
  let oldest: { id: string; lastActiveAt: number } | undefined;
  for (const { id, lastActiveAt } of list) {
    if (lastActiveAt === undefined || lastActiveAt > cutoff) continue;
    if (oldest === undefined || lastActiveAt < oldest.lastActiveAt) oldest = { id, lastActiveAt };
  }
  return oldest?.id;
};

export class Conversations extends Context.Service<Conversations, ConversationsShape>()(
  "@gram/server/Conversations",
) {
  static readonly layer: Layer.Layer<
    Conversations,
    never,
    ThreadStore | ThreadRuntimes | EventSink | EventHub | ServerConfig
  > = Layer.effect(
    Conversations,
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const runtimes = yield* ThreadRuntimes;
      const sink = yield* EventSink;
      const hub = yield* EventHub;
      const config = yield* ServerConfig;
      const lock = yield* Semaphore.make(1);

      const on = Effect.map(
        store.getSettings,
        (settings) => embeddingOn(settings) && config.eventSink !== undefined,
      );

      const ownerOf: ConversationsShape["ownerOf"] = (id) =>
        Effect.map(store.listThreads, (threads) => threads.find((thread) => owns(thread, id)));

      const told = (conversation: string, owner: ThreadId | undefined) =>
        sink.record({
          type: "conversation.owner",
          ...(owner === undefined ? {} : { threadId: owner }),
          data: { conversation, ...(owner === undefined ? {} : { owner }) },
        });

      const update = (
        threadId: ThreadId,
        f: (list: ReadonlyArray<OwnedConversation>) => ReadonlyArray<OwnedConversation>,
      ) =>
        runtimes.updateThread(threadId, (thread) => {
          const next = f(thread.conversations ?? []);
          const { conversations: _, ...rest } = thread;
          return next.length === 0 ? rest : { ...rest, conversations: [...next] };
        });

      const touch = (threadId: ThreadId, ref: ConversationRef, lastActiveAt: number) =>
        update(threadId, (list) =>
          list.map((each) => (each.id === ref.id ? { ...each, ...ref, lastActiveAt } : each)),
        ).pipe(Effect.ignore);

      const slotFor = (thread: Thread, now: number) =>
        Effect.gen(function* () {
          const list = thread.conversations ?? [];
          if (list.length < CONVERSATIONS_PER_THREAD_MAX) return { shed: undefined };
          const shed = oldestIdle(list, now - CONVERSATION_IDLE_MS);
          if (shed !== undefined) return { shed };
          if (list.some((each) => each.lastActiveAt === undefined))
            yield* update(thread.id, (owned) =>
              owned.map((each) =>
                each.lastActiveAt === undefined ? { ...each, lastActiveAt: now } : each,
              ),
            ).pipe(Effect.ignore);
          return undefined;
        });

      const accept = (
        thread: ThreadId,
        conversation: ConversationRef,
        lastActiveAt: number,
        shed: string | undefined,
      ) =>
        Effect.gen(function* () {
          const saved = yield* update(thread, (list) => [
            ...list.filter((each) => each.id !== shed),
            { ...conversation, lastActiveAt },
          ]).pipe(Effect.option);
          if (Option.isNone(saved)) return;
          if (shed !== undefined) yield* told(shed, undefined);
          yield* told(conversation.id, thread);
        });

      const arrive: ConversationsShape["arrive"] = (threadId, conversation) =>
        lock.withPermits(1)(
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const owner = yield* ownerOf(conversation.id);
            if (owner !== undefined) {
              yield* touch(
                owner.id,
                owner.id === threadId ? conversation : { id: conversation.id },
                now,
              );
              return owner.id;
            }
            const thread = yield* store.getThread(threadId).pipe(Effect.option);
            if (Option.isNone(thread)) return threadId;
            const slot = yield* slotFor(thread.value, now);
            if (slot !== undefined) yield* accept(threadId, conversation, now, slot.shed);
            return threadId;
          }),
        );

      const claim: ConversationsShape["claim"] = (threadId, conversation) =>
        lock.withPermits(1)(
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const owner = yield* ownerOf(conversation.id);
            const thread = yield* store.getThread(threadId).pipe(Effect.option);
            if (Option.isNone(thread)) return owner?.id ?? threadId;
            if (owner?.id === threadId) {
              yield* touch(threadId, conversation, now);
              return threadId;
            }
            const slot = yield* slotFor(thread.value, now);
            if (slot === undefined) return owner?.id ?? threadId;
            const ref = owner?.conversations?.find((each) => each.id === conversation.id);
            if (owner !== undefined)
              yield* update(owner.id, (list) =>
                list.filter((each) => each.id !== conversation.id),
              ).pipe(Effect.ignore);
            yield* accept(threadId, { ...ref, ...conversation }, now, slot.shed);
            return threadId;
          }),
        );

      const hand: ConversationsShape["hand"] = (from, to, ids) =>
        lock.withPermits(1)(
          Effect.gen(function* () {
            if (ids.length === 0) return;
            const source = yield* store
              .getThread(from)
              .pipe(Effect.mapError(() => refuse("That thread is gone.")));
            const target = yield* store
              .getThread(to)
              .pipe(Effect.mapError(() => refuse("That thread is gone.")));
            const moving = [...new Set(ids)].map((id) =>
              (source.conversations ?? []).find((each) => each.id === id),
            );
            const refs = moving.flatMap((each) => (each === undefined ? [] : [each]));
            const missing = ids.filter((_, i) => moving[i] === undefined);
            if (missing.length > 0)
              return yield* refuse(
                `You don't own the conversation ${missing.join(", ")}, so it can't be handed on.`,
              );
            if ((target.conversations ?? []).length + refs.length > CONVERSATIONS_PER_THREAD_MAX)
              return yield* refuse(
                `A thread owns at most ${CONVERSATIONS_PER_THREAD_MAX} conversations.`,
              );
            const gone = new Set(refs.map((ref) => ref.id));
            yield* update(from, (list) => list.filter((each) => !gone.has(each.id))).pipe(
              Effect.mapError((e) => refuse(e.message)),
            );
            const lastActiveAt = yield* Clock.currentTimeMillis;
            yield* update(to, (list) => [
              ...list,
              ...refs.map((ref) => ({ ...ref, lastActiveAt })),
            ]).pipe(Effect.mapError((e) => refuse(e.message)));
            for (const ref of refs) yield* told(ref.id, to);
          }),
        );

      const reply: ConversationsShape["reply"] = (threadId, id, text, key, files = []) =>
        lock.withPermits(1)(
          Effect.gen(function* () {
            if (!(yield* on)) return yield* refuse(NO_HOST);
            if (text.trim() === "" || text.length > CONVERSATION_REPLY_MAX)
              return yield* refuse(`A reply is 1 to ${CONVERSATION_REPLY_MAX} characters.`);
            const thread = yield* store
              .getThread(threadId)
              .pipe(Effect.mapError(() => refuse("That thread is gone.")));
            if (!owns(thread, id))
              return yield* refuse(
                `This thread doesn't own the conversation ${id}, so it can't reply there. Reply only in a conversation a message came to you from, or one you were handed.`,
              );
            const replyId = createHash("sha256")
              .update(`${threadId}\0${id}\0${key}`)
              .digest("hex")
              .slice(0, 32);
            const kept = yield* keepReplyFiles(config.dataDir, replyId, text, files);
            yield* sink.record({
              type: "conversation.reply",
              threadId,
              ...(thread.workspaceId === undefined ? {} : { workspaceId: thread.workspaceId }),
              data: {
                id: replyId,
                conversation: id,
                text,
                ...(files.length === 0
                  ? {}
                  : {
                      files: files.map(({ name, mediaType, size, sha256 }) => ({
                        name,
                        mediaType,
                        size,
                        sha256,
                      })),
                    }),
              },
            });
            yield* touch(threadId, { id }, yield* Clock.currentTimeMillis);
            return { id: replyId, kept };
          }),
        );

      yield* hub.internalEvents(isThreadRemoved, "conversations").pipe(
        Stream.runForEach(({ threadId }) =>
          lock.withPermits(1)(
            Effect.gen(function* () {
              const closed = (yield* store.listClosed).find((each) => each.thread.id === threadId);
              const left = closed?.thread.conversations ?? [];
              if (left.length === 0) return;
              const parent = closed?.thread.spawnedBy?.threadId;
              const back =
                parent === undefined
                  ? undefined
                  : Option.getOrUndefined(yield* store.getThread(parent).pipe(Effect.option));
              if (back !== undefined) {
                const room = CONVERSATIONS_PER_THREAD_MAX - (back.conversations ?? []).length;
                const taken = left
                  .filter((each) => !owns(back, each.id))
                  .slice(0, Math.max(0, room));
                if (taken.length > 0) {
                  const lastActiveAt = yield* Clock.currentTimeMillis;
                  yield* update(back.id, (list) => [
                    ...list,
                    ...taken.map((ref) => ({ ...ref, lastActiveAt })),
                  ]).pipe(Effect.ignore);
                }
                for (const each of left)
                  yield* told(each.id, taken.includes(each) ? back.id : undefined);
                return;
              }
              for (const each of left) yield* told(each.id, undefined);
            }),
          ),
        ),
        Effect.forkScoped,
      );

      return { on, arrive, claim, ownerOf, hand, reply };
    }),
  );
}

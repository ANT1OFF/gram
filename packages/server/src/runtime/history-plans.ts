import {
  type AgentUnavailable,
  effectiveCheckout,
  type HostId,
  hostOf,
  type Thread,
  type GramUIMessage,
  InvalidState,
  type ThreadId,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { EventHubShape } from "../events/event-hub.ts";
import * as Clock from "effect/Clock";
import {
  locked,
  feedLocked,
  makeThreadId,
  type GetRuntime,
  type Runtime,
} from "./runtime-state.ts";
import { neverHeard } from "./session-restarts.ts";
import type { RewindPlan, ForkPlan, ThreadRuntimesShape } from "./thread-runtimes-shape.ts";
import { samePath } from "@gram/git";
import {
  attachmentsDir,
  copyForkedAttachments,
  referencedAttachments,
} from "../attachments/attachments.ts";
import { bringAttachments, type ObjectStoreShape } from "../embedding/object-store.ts";
import type { ServerConfigShape } from "../config.ts";
import type { TurnLifecycle } from "./turn-lifecycle.ts";
import type { AgentHosts } from "./agent-hosts.ts";
import type { FeedWriter } from "./feed-writer.ts";

export interface ResumeOptions {
  readonly resumeId?: string;
  readonly fork?: boolean;
  readonly resumeAt?: string;
  readonly forkAtEnd?: boolean;
  readonly lastHeard?: ReadonlyArray<string>;
  readonly sessionId?: string;
  readonly codexHome?: NonNullable<Thread["codexHome"]>;
}

/** Whether the thread went on in a new agent session after `message`: a handoff, or a lost conversation. */
export const replacesSession = (message: GramUIMessage): boolean =>
  message.parts.some(
    (part) =>
      part.type === "data-handoff" ||
      (part.type === "data-session-restart" &&
        (part.data.conversationLost !== undefined ||
          part.data.retold !== undefined ||
          part.data.relocated?.session === "rebuilt")),
  );

/**
 * Whether `messageId` was written before the thread's latest handoff, or before the latest new
 * session that replaced a conversation that wasn't found, marker included. Such a message's `agentMessageIds` belong to the agent session the handoff left behind, while
 * `Thread.agentSessionId` names the one that replaced it, so resuming or forking "at" it would ask
 * the new session for a message it never held.
 */
export const beforeHandoff = (
  messages: ReadonlyArray<GramUIMessage>,
  messageId: string,
): boolean => {
  const marker = messages.findLastIndex(replacesSession);
  const at = messages.findIndex((message) => message.id === messageId);
  return marker >= 0 && at >= 0 && at <= marker;
};

export const BEFORE_HANDOFF =
  "that message is from before a session handoff or a new session, and the agent's current session doesn't hold it";

const REWIND_UNSUPPORTED = "this thread's agent can't take its conversation back to a message";

export const RESERVED_REWIND =
  "the thread is closing or its worktree is being cleaned up; rewind it after";

const lastMessageWhere = (
  store: ThreadStoreShape,
  threadId: ThreadId,
  keep: (message: GramUIMessage) => boolean,
) =>
  Effect.gen(function* () {
    for (let window = 16; ; window *= 8) {
      const tail = yield* store.lastMessages(threadId, window);
      const found = tail.findLast(keep);
      if (found !== undefined || tail.length < window) return found;
    }
  });

/** What resume planning reads: the thread's stored history. */
export interface ResumePlansDeps {
  readonly store: ThreadStoreShape;
}

/** How a thread's next session resumes its agent's conversation. */
export const makeResumePlans = ({ store }: ResumePlansDeps) => {
  const resumeOptions = (thread: Thread, resumeAt: string | undefined) =>
    Effect.gen(function* () {
      const home: ResumeOptions =
        thread.codexHome === undefined ? {} : { codexHome: thread.codexHome };
      if (thread.agentSessionId !== undefined && thread.agentSessionUnused !== true) {
        const last =
          resumeAt === undefined
            ? yield* lastMessageWhere(
                store,
                thread.id,
                (m) => replacesSession(m) || (m.metadata?.agentMessageIds?.length ?? 0) > 0,
              )
            : undefined;
        const lastHeard =
          last === undefined || replacesSession(last) ? undefined : last.metadata?.agentMessageIds;
        const at =
          resumeAt ??
          (thread.rewoundTo !== undefined && lastHeard?.includes(thread.rewoundTo) === true
            ? thread.rewoundTo
            : undefined);
        const options: ResumeOptions = {
          resumeId: thread.agentSessionId,
          ...(at === undefined ? {} : { resumeAt: at }),
          ...(lastHeard === undefined ? {} : { lastHeard }),
          ...home,
        };
        return options;
      }
      const sameId: ResumeOptions = {
        ...(thread.agentSessionId === undefined ? {} : { sessionId: thread.agentSessionId }),
        ...home,
      };
      const source = thread.forkedFrom;
      if (source?.agentSessionId === undefined) return sameId;
      const unsent = new Set<string>((yield* store.listQueue(thread.id)).map((item) => item.id));
      const anchor =
        resumeAt ??
        (yield* lastMessageWhere(
          store,
          thread.id,
          (m) => !unsent.has(m.id) && !neverHeard(m),
        ))?.metadata?.agentMessageIds?.at(-1);
      const sourceEnd =
        anchor === undefined || source.threadId === undefined
          ? undefined
          : (yield* lastMessageWhere(store, source.threadId, (m) => !neverHeard(m)))?.metadata
              ?.agentMessageIds;
      const options: ResumeOptions =
        anchor === undefined
          ? sameId
          : {
              resumeId: source.agentSessionId,
              fork: true,
              resumeAt: anchor,
              ...(sourceEnd?.at(-1) === anchor ? { forkAtEnd: true } : {}),
              ...(thread.agentSessionId === undefined ? {} : { sessionId: thread.agentSessionId }),
              ...(source.codexHome === undefined ? {} : { codexHome: source.codexHome }),
            };
      return options;
    });

  return { resumeOptions };
};

/**
 * Why a fork of `source` can't be made on `hostId`, or `undefined` when it can. The fork resumes the
 * source's agent session, whose transcript is on the machine it ran on (the source's checkout's), so
 * the fork runs there too: nothing carries a conversation's history to another machine.
 */
export const forkHostRefusal = (
  source: Pick<Thread, "id" | "checkout" | "currentCheckout">,
  hostId: HostId,
): InvalidState | undefined =>
  hostOf(effectiveCheckout(source)) === hostId
    ? undefined
    : new InvalidState({
        threadId: source.id,
        message:
          "A fork stays on the machine its conversation ran on, where its history is: fork into a worktree on that machine.",
      });

/** Runs a rewind and tells the server's own consumers which messages it took out of the thread. */
export const publishRemoved = <A, E, R>(
  {
    store,
    hub,
  }: { readonly store: Pick<ThreadStoreShape, "listMessages">; readonly hub: EventHubShape },
  threadId: ThreadId,
  rewind: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const before = yield* store.listMessages(threadId);
    const done = yield* rewind;
    const kept = new Set((yield* store.listMessages(threadId)).map((message) => message.id));
    const ids = before.flatMap(({ id }) => (kept.has(id) ? [] : [id]));
    if (ids.length > 0) yield* hub.publishOwn({ type: "messages.removed", threadId, ids });
    return done;
  });

/** What rewinding and forking read and change beside the stored history. */
export interface HistoryMethodsDeps {
  readonly objects: Pick<ObjectStoreShape, "fetch">;
  readonly store: ThreadStoreShape;
  readonly hub: EventHubShape;
  readonly runtimes: ReadonlyMap<ThreadId, Runtime>;
  readonly hosts: AgentHosts["Service"];
  readonly config: ServerConfigShape;
  readonly getRuntime: GetRuntime;
  readonly stopSession: TurnLifecycle["stopSession"];
  readonly failUnavailable: TurnLifecycle["failUnavailable"];
  readonly publishUpsert: TurnLifecycle["publishUpsert"];
  readonly replaceFeed: FeedWriter["replaceFeed"];
  readonly openSession: (
    rt: Runtime,
    thread: Thread,
    resumeAt?: string,
    switchAttempt?: string,
  ) => Effect.Effect<void, AgentUnavailable>;
}

/** The `ThreadRuntimes` methods that rewind a thread or fork it at a message. */
export const makeHistoryMethods = ({
  objects,
  store,
  hub,
  runtimes,
  hosts,
  config,
  getRuntime,
  stopSession,
  failUnavailable,
  publishUpsert,
  replaceFeed,
  openSession,
}: HistoryMethodsDeps): Pick<
  ThreadRuntimesShape,
  "rewindTarget" | "rewind" | "forkTarget" | "fork"
> => ({
  rewindTarget: (threadId, messageId) =>
    Effect.gen(function* () {
      const thread = yield* store.getThread(threadId);
      const rt = yield* getRuntime(threadId);
      const invalid = (message: string) =>
        Effect.fail(new InvalidState({ message, threadId, status: rt.status }));
      if (rt.closing || rt.reserved) return yield* invalid(RESERVED_REWIND);
      if (
        yield* locked(
          rt,
          Effect.sync(() => rt.turn !== undefined || rt.status === "starting"),
        )
      ) {
        return yield* invalid("can't rewind while the agent is working");
      }
      const target = yield* store.getMessage(threadId, messageId);
      const turn = yield* store.getMessageTurn(threadId, messageId);
      if (target === undefined || turn === undefined) {
        return yield* invalid(`unknown message ${messageId}`);
      }
      let anchor =
        target.role === "user" ? yield* store.previousMessage(threadId, messageId) : target;
      while (anchor !== undefined && target.role === "user" && neverHeard(anchor)) {
        anchor = yield* store.previousMessage(threadId, anchor.id);
      }
      const resumeAt = anchor?.metadata?.agentMessageIds?.at(-1);
      if (anchor !== undefined && resumeAt === undefined) {
        return yield* invalid("the agent can't resume at that message");
      }
      const rewinds = yield* hosts.get(thread.model.agent).pipe(
        Effect.map(({ capabilities }) => capabilities.rewind !== "none"),
        Effect.orElseSucceed(() => true),
      );
      if (resumeAt !== undefined && !rewinds) return yield* invalid(REWIND_UNSUPPORTED);
      if (resumeAt !== undefined && thread.agentSessionId === undefined) {
        return yield* invalid("the thread has no agent session to rewind");
      }
      if (anchor !== undefined && beforeHandoff(yield* store.listMessages(threadId), anchor.id)) {
        return yield* invalid(BEFORE_HANDOFF);
      }
      const plan: RewindPlan = {
        messageId,
        role: target.role,
        turnId: turn.turnId,
        cwd: thread.checkout.path,
        resumeAt,
      };
      return plan;
    }),
  rewind: (threadId, plan, restoreFiles) =>
    Effect.gen(function* () {
      const rt = yield* getRuntime(threadId);
      yield* store.getThread(threadId);
      const refused = new InvalidState({ message: RESERVED_REWIND, threadId, status: rt.status });
      if (rt.closing || rt.reserved) return yield* refused;
      yield* stopSession(rt, "rewind");
      yield* locked(
        rt,
        Effect.gen(function* () {
          if (rt.closing || rt.reserved) return yield* refused;
          if (rt.turn !== undefined) {
            return yield* new InvalidState({
              message: "can't rewind while the agent is working",
              threadId,
              status: rt.status,
            });
          }
          const thread = yield* feedLocked(
            rt,
            publishRemoved(
              { store, hub },
              threadId,
              Effect.gen(function* () {
                const committed = yield* store.rewindThread(threadId, plan, restoreFiles);
                rt.open.clear();
                yield* replaceFeed(rt);
                return committed;
              }),
            ),
          );
          rt.lostSession = undefined;
          yield* openSession(rt, thread, plan.resumeAt).pipe(
            Effect.catchTag("AgentUnavailable", (e) => failUnavailable(rt, e)),
          );
        }),
      );
    }),
  forkTarget: (threadId, messageId) =>
    Effect.gen(function* () {
      const rt = yield* getRuntime(threadId);
      const source = yield* store.getThread(threadId);
      const invalid = (message: string) =>
        Effect.fail(new InvalidState({ message, threadId, status: rt.status }));
      if (
        yield* locked(
          rt,
          Effect.sync(() => rt.turn !== undefined || rt.status === "starting"),
        )
      ) {
        return yield* invalid("can't fork while the agent is working");
      }
      const target =
        messageId === undefined
          ? (yield* store.listMessages(threadId)).findLast((m) => !neverHeard(m))
          : yield* store.getMessage(threadId, messageId);
      if (target === undefined) {
        return yield* invalid(
          messageId === undefined ? "there's nothing to fork yet" : `unknown message ${messageId}`,
        );
      }
      const resumeAt = target.metadata?.agentMessageIds?.at(-1);
      if (resumeAt === undefined) return yield* invalid("the agent can't resume at that message");
      if (source.agentSessionId === undefined) {
        return yield* invalid("the thread has no agent session to fork");
      }
      if (beforeHandoff(yield* store.listMessages(threadId), target.id)) {
        return yield* invalid(BEFORE_HANDOFF);
      }
      const turn = yield* store.getMessageTurn(threadId, target.id);
      const plan: ForkPlan = {
        source,
        messageId: target.id,
        role: target.role,
        turnId: turn?.turnId,
        resumeAt,
      };
      return plan;
    }),
  fork: (plan, { checkout, title }) =>
    Effect.gen(function* () {
      const { source } = plan;
      const elsewhere = forkHostRefusal(source, hostOf(checkout));
      if (elsewhere !== undefined) return yield* elsewhere;
      const inUse = [...runtimes.values()].some(
        (other) =>
          other.session !== undefined &&
          other.cwd !== undefined &&
          samePath(other.cwd, checkout.path),
      );
      if (inUse) {
        return yield* new InvalidState({
          message: "Fork into a new worktree: the source checkout is in use",
          threadId: source.id,
        });
      }
      const now = yield* Clock.currentTimeMillis;
      const thread: Thread = {
        id: makeThreadId(),
        projectId: source.projectId,
        title: title ?? `Fork of ${source.title}`,
        userNamed: title !== undefined,
        model: source.model,
        mode: source.mode,
        checkout,
        labels: [],
        pinned: false,
        parked: false,
        forkedFrom: {
          threadId: source.id,
          ...(source.agentSessionId === undefined ? {} : { agentSessionId: source.agentSessionId }),
          ...(source.codexHome === undefined ? {} : { codexHome: source.codexHome }),
        },
        ...(source.profile === undefined ? {} : { profile: source.profile }),
        ...(source.readableBy === undefined ? {} : { readableBy: source.readableBy }),
        ...(source.readableBy === undefined || source.readers === undefined
          ? {}
          : { readers: source.readers }),
        unread: false,
        createdAt: now,
        lastActivityAt: now,
      };
      const stored = yield* store.insertThread(thread);
      const copies = yield* store.copyMessages(source.id, thread.id, plan.messageId);
      const attached = referencedAttachments(copies);
      yield* bringAttachments(objects, config.dataDir, source.id, attached);
      const owned = yield* copyForkedAttachments(
        attachmentsDir(config.dataDir),
        source.id,
        thread.id,
        copies,
      );
      for (const message of owned) yield* store.upsertMessage(thread.id, message);
      yield* publishUpsert(stored);
      yield* hub.publishOwn({ type: "messages.replaced", threadId: thread.id });
      return stored;
    }),
});

/** What `makeResumePlans` gives the rest of `ThreadRuntimes`. */
export type ResumePlans = ReturnType<typeof makeResumePlans>;

import {
  type AgentKind,
  type GramUIMessage,
  InvalidState,
  MessageId,
  type SessionRestartData,
  type Thread,
  type ThreadId,
  TurnId,
} from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { randomUUID } from "node:crypto";
import {
  attachmentsDir,
  copyForkedAttachments,
  referencedAttachments,
} from "../attachments/attachments.ts";
import type { ServerConfigShape } from "../config.ts";
import { bringAttachments, type ObjectStoreShape } from "../embedding/object-store.ts";
import type { EventHubShape } from "../events/event-hub.ts";
import type { StoredMessage, ThreadStoreShape } from "../persistence/thread-store.ts";
import type { AgentHosts } from "./agent-hosts.ts";
import type { FeedWriter } from "./feed-writer.ts";
import {
  beforeHandoff,
  type HistoryMethodsDeps,
  makeHistoryMethods,
  publishRemoved,
} from "./history-plans.ts";
import { feedLocked, type GetRuntime, locked, type Runtime } from "./runtime-state.ts";
import { isRestartMarker } from "./session-restarts.ts";
import type { ThreadPoint, ThreadRuntimesShape } from "./thread-runtimes-shape.ts";
import { endCheckpointId } from "./turn-files.ts";
import type { LimitResume } from "./limit-resume.ts";
import type { MessageQueue } from "./message-queue.ts";
import type { NotifyObservers } from "./runtime-observer.ts";
import type { TurnLifecycle } from "./turn-lifecycle.ts";
import type { TurnSaves } from "./turn-saves.ts";

const PAGE = 500;

export const CODING_ONLY = {
  orchestrator:
    "An orchestrator's thread can't be branched or rewound: it runs its workspace. Branch one of its workers instead.",
  agent: "An agent's run can't be branched or rewound. Start the agent again instead.",
  moved: "The thread was moved elsewhere, so this copy stays as it is.",
  elsewhere: "The thread runs on another server, so it can't be branched or rewound here.",
  waiting: "The thread has no machine yet. Try again once it runs.",
} as const;

export const BRANCH_AT_WORK =
  "The thread is at work on that message. Stop it first, or branch from a message before it.";
export const NOTHING_TO_BRANCH = "There is nothing to branch yet.";
export const REWIND_AT_WORK = "The thread is at work. Stop it first, then go back.";
export const REWIND_WAITS =
  "The thread is waiting on an answer. Answer it or stop the thread first, then go back.";
export const REWIND_ARCHIVED = "The thread is archived. Bring it back first, then go back.";
export const WENT_ON = "The thread went on meanwhile. Look at it again.";
export const POINT_CLOSING = "The thread is closing.";
export const POINT_RESERVED = "The thread's worktree is in use. Try again in a moment.";
export const NO_SUCH_POINT = "That message isn't in this thread.";

/** Why a thread can't be branched or rewound at any message, or `undefined` when it can. */
export const pointRefusal = (thread: Thread): string | undefined => {
  if (thread.role !== undefined) return CODING_ONLY.orchestrator;
  if (thread.profile !== undefined) return CODING_ONLY.agent;
  if (thread.transferredTo !== undefined) return CODING_ONLY.moved;
  if (thread.sentTo !== undefined) return CODING_ONLY.elsewhere;
  if (thread.awaitingMachine !== undefined) return CODING_ONLY.waiting;
  return undefined;
};

const sessionOf = (thread: Thread) =>
  thread.agentSessionId !== undefined && thread.agentSessionUnused !== true
    ? { agentSessionId: thread.agentSessionId, codexHome: thread.codexHome }
    : thread.forkedFrom?.agentSessionId === undefined
      ? undefined
      : {
          agentSessionId: thread.forkedFrom.agentSessionId,
          codexHome: thread.forkedFrom.codexHome,
        };

/**
 * Where the agent's session is taken up again to know `messages` up to `cut` and nothing after, or
 * undefined where it can't be: the last kept message has no id of the agent's, is from before a new
 * session, or shares its id with one that isn't kept.
 */
export const resumePointOf = (
  messages: ReadonlyArray<GramUIMessage>,
  cut: number,
): string | undefined => {
  const last = messages.slice(0, cut).findLast((message) => !isRestartMarker(message));
  const at = last?.metadata?.agentMessageIds?.at(-1);
  if (last === undefined || at === undefined || beforeHandoff(messages, last.id)) return undefined;
  return messages
    .slice(cut)
    .some((message) => message.metadata?.agentMessageIds?.includes(at) === true)
    ? undefined
    : at;
};

const rowOf = ({ message, turnId }: StoredMessage) => ({
  role: message.role,
  turnId: turnId === undefined ? undefined : TurnId.make(turnId),
});

const retoldMessage = (
  retold: NonNullable<SessionRestartData["retold"]>,
  at: number,
): GramUIMessage => ({
  id: MessageId.make(`retold-${randomUUID()}`),
  role: "assistant",
  parts: [{ type: "data-session-restart", id: randomUUID(), data: { at, retold } }],
  metadata: { createdAt: at },
});

const said = (row: StoredMessage) => !isRestartMarker(row.message);

const cutAt = (
  rows: ReadonlyArray<StoredMessage>,
  messageId: string,
): Effect.Effect<number, InvalidState> => {
  const index = rows.findIndex(({ message }) => message.id === messageId);
  return index < 0
    ? Effect.fail(new InvalidState({ message: NO_SUCH_POINT }))
    : Effect.succeed(rows[index]!.role === "user" ? index : index + 1);
};

const checkpointsBestFirst = (
  rows: ReadonlyArray<StoredMessage>,
  cut: number,
  before: boolean,
): ReadonlyArray<string> => {
  const last = rows.slice(0, cut).findLast(said)?.turnId;
  const next = rows.slice(cut).find(said)?.turnId;
  const end = last === undefined ? [] : [endCheckpointId(last)];
  const start = next === undefined ? [] : [next];
  return before ? [...start, ...end] : [...end, ...start];
};

const insideTurn = (rows: ReadonlyArray<StoredMessage>, cut: number): boolean => {
  const last = rows.slice(0, cut).findLast(said)?.turnId;
  return last !== undefined && last === rows.slice(cut).find(said)?.turnId;
};

const BRANCHED_TITLE = / \(branch(?: (\d+))?\)$/;

/** A branch's name until it is given one: its source's, told apart from it in a list. */
export const branchTitle = (source: string): string => {
  const found = BRANCHED_TITLE.exec(source);
  return found === null
    ? `${source} (branch)`
    : `${source.slice(0, found.index)} (branch ${Number(found[1] ?? 1) + 1})`;
};

const seenOf = (last: string | undefined, queue: Runtime["queue"]) =>
  [last ?? "", ...queue.map(({ id }) => id)].join(" ");

const refusedNow = (rt: Runtime, thread: Thread): string | undefined =>
  pointRefusal(thread) ?? (rt.closing ? POINT_CLOSING : rt.reserved ? POINT_RESERVED : undefined);

const pointAt = (
  thread: Thread,
  rows: ReadonlyArray<StoredMessage>,
  cut: number,
  before: boolean,
  goesOn: boolean,
): Omit<ThreadPoint, "now" | "seen"> => {
  const messages = rows.map((row) => row.message);
  const session = goesOn ? sessionOf(thread) : undefined;
  const resumeAt = session === undefined ? undefined : resumePointOf(messages, cut);
  const keeps = messages.slice(0, cut).some((message) => !isRestartMarker(message));
  return {
    thread,
    upTo: keeps ? messages[cut - 1]?.id : undefined,
    ...(rows[cut] === undefined
      ? {}
      : { from: { messageId: rows[cut].message.id, ...rowOf(rows[cut]) } }),
    files: insideTurn(rows, cut) ? [] : checkpointsBestFirst(rows, cut, before),
    insideTurn: insideTurn(rows, cut),
    session:
      session === undefined || resumeAt === undefined
        ? undefined
        : {
            agentSessionId: session.agentSessionId,
            resumeAt,
            ...(session.codexHome === undefined ? {} : { codexHome: session.codexHome }),
          },
    conversation: !keeps || resumeAt !== undefined ? "kept" : "retold",
  };
};

export interface ThreadPointsDeps {
  readonly objects: Pick<ObjectStoreShape, "fetch">;
  readonly store: ThreadStoreShape;
  readonly hub: EventHubShape;
  readonly hosts: AgentHosts["Service"];
  readonly config: Pick<ServerConfigShape, "dataDir">;
  readonly getRuntime: GetRuntime;
  readonly stopSession: TurnLifecycle["stopSession"];
  readonly setStatus: TurnLifecycle["setStatus"];
  readonly publishUpsert: TurnLifecycle["publishUpsert"];
  readonly replaceFeed: FeedWriter["replaceFeed"];
  readonly create: ThreadRuntimesShape["create"];
  readonly notifyObservers: NotifyObservers;
  readonly syncQueue: MessageQueue["syncQueue"];
  readonly forgetWait: LimitResume["forgetWait"];
  readonly settled: TurnSaves["settled"];
}

/**
 * The `ThreadRuntimes` methods that branch a thread at any message or take it back to one. An
 * agent's message is the last one kept; a person's is left out with all after it. The agent's own
 * session goes on where it holds that point (`resumePointOf`), and otherwise a new one is told the
 * turns that are kept, which the transcript marks (`SessionRestartData.retold`).
 */
export const makePointMethods = ({
  objects,
  store,
  hub,
  hosts,
  config,
  getRuntime,
  stopSession,
  setStatus,
  publishUpsert,
  replaceFeed,
  create,
  notifyObservers,
  syncQueue,
  forgetWait,
  settled: filesSettled,
}: ThreadPointsDeps): Pick<
  ThreadRuntimesShape,
  "branchPoint" | "branch" | "rewindPoint" | "rewindTo" | "filesSettled"
> => {
  const readAll = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const all: Array<StoredMessage> = [];
      for (;;) {
        const page = yield* store.storedMessages(threadId, {
          afterSeq: all.at(-1)?.seq ?? 0,
          limit: PAGE,
        });
        all.push(...page);
        if (page.length < PAGE) return all;
      }
    });

  const resumesAt = (agent: AgentKind) =>
    hosts.get(agent).pipe(
      Effect.map(({ capabilities }) => ({
        fork: capabilities.fork && capabilities.rewind !== "none",
        rewind: capabilities.rewind !== "none",
      })),
      Effect.orElseSucceed(() => ({ fork: false, rewind: false })),
    );

  const rewindRefusal = (rt: Runtime, thread: Thread) =>
    Effect.gen(function* () {
      const refused = refusedNow(rt, thread);
      if (refused !== undefined) return refused;
      if (thread.parked) return REWIND_ARCHIVED;
      if ((yield* store.listRequests(thread.id)).length > 0) return REWIND_WAITS;
      return rt.turn !== undefined || rt.status === "starting" || rt.status === "running"
        ? REWIND_AT_WORK
        : undefined;
    });

  return {
    filesSettled,
    branchPoint: (threadId, messageId, model) =>
      Effect.gen(function* () {
        const thread = yield* store.getThread(threadId);
        const rt = yield* getRuntime(threadId);
        const invalid = (message: string) =>
          new InvalidState({ message, threadId, status: rt.status });
        const refused = refusedNow(rt, thread);
        if (refused !== undefined) return yield* invalid(refused);
        yield* filesSettled(threadId);
        const { turnId, unsent, open } = yield* locked(
          rt,
          Effect.sync(() => ({
            turnId: rt.turn?.id,
            open: new Set<string>(rt.open.keys()),
            unsent: [rt.launch?.id, rt.inFlight?.id].filter((id) => id !== undefined),
          })),
        );
        const waiting = new Set<string>([
          ...unsent,
          ...(yield* store.listQueue(threadId)).map((item) => item.id),
        ]);
        const rows = yield* readAll(threadId);
        const begunNotStored =
          messageId !== undefined &&
          open.has(messageId) &&
          !rows.some(({ message }) => message.id === messageId);
        if (begunNotStored) return yield* invalid(BRANCH_AT_WORK);
        const first = rows.findIndex(
          (row) => waiting.has(row.message.id) || (turnId !== undefined && row.turnId === turnId),
        );
        const settled = first < 0 ? rows.length : first;
        const cut = messageId === undefined ? settled : yield* cutAt(rows, messageId);
        const before = messageId === undefined ? first >= 0 : rows[cut]?.message.id === messageId;
        if (cut > settled) return yield* invalid(BRANCH_AT_WORK);
        if (messageId === undefined && !rows.slice(0, cut).some((r) => !isRestartMarker(r.message)))
          return yield* invalid(NOTHING_TO_BRANCH);
        const goesOn =
          (model === undefined || model.agent === thread.model.agent) &&
          (yield* resumesAt(thread.model.agent)).fork;
        return {
          ...pointAt(thread, rows, cut, before, goesOn),
          now: cut === rows.length && turnId === undefined,
          seen: seenOf(rows.at(-1)?.message.id, rt.queue),
        };
      }),

    branch: (point, { id, projectRoot, place, title, model, mode, files, input, privacy }) =>
      Effect.gen(function* () {
        const { thread: source, session, upTo, conversation } = point;
        const messages =
          upTo === undefined ? [] : (yield* readAll(source.id)).map((row) => row.message);
        const kept = messages.slice(0, messages.findIndex((each) => each.id === upTo) + 1);
        yield* bringAttachments(objects, config.dataDir, source.id, referencedAttachments(kept));
        const attached = attachmentsDir(config.dataDir);
        const copies = kept.map((message): GramUIMessage => ({ ...message, id: randomUUID() }));
        const changed = new Map(
          (yield* copyForkedAttachments(attached, source.id, id, copies)).map((message) => [
            message.id,
            message,
          ]),
        );
        const mark =
          conversation === "retold"
            ? [retoldMessage("branch", yield* Clock.currentTimeMillis)]
            : [];
        return yield* create({
          id,
          projectRoot,
          ...place,
          model: model ?? source.model,
          mode: mode ?? source.mode,
          ...(title === undefined ? {} : { title }),
          ...(input === undefined ? {} : { input }),
          deferOpen: true,
          ...(privacy === undefined ? {} : privacy),
          branched: {
            title: branchTitle(source.title),
            forkedFrom: {
              threadId: source.id,
              ...(session === undefined
                ? {}
                : {
                    agentSessionId: session.agentSessionId,
                    ...(session.codexHome === undefined ? {} : { codexHome: session.codexHome }),
                  }),
            },
            branchedAt: {
              ...(upTo === undefined ? {} : { messageId: upTo }),
              conversation,
              files,
            },
            from: source.id,
            messages: [...copies.map((copy) => changed.get(copy.id) ?? copy), ...mark],
          },
        });
      }),

    rewindPoint: (threadId, messageId) =>
      Effect.gen(function* () {
        const thread = yield* store.getThread(threadId);
        const rt = yield* getRuntime(threadId);
        const refused = yield* rewindRefusal(rt, thread);
        if (refused !== undefined)
          return yield* new InvalidState({ message: refused, threadId, status: rt.status });
        const queue = [...rt.queue];
        const rows = yield* readAll(threadId);
        const cut = yield* cutAt(rows, messageId);
        yield* filesSettled(threadId);
        const { fork, rewind } = yield* resumesAt(thread.model.agent);
        const own = thread.agentSessionId !== undefined && thread.agentSessionUnused !== true;
        const before = rows[cut]?.message.id === messageId;
        return {
          ...pointAt(thread, rows, cut, before, own ? rewind : fork),
          ...(cut === rows.length ? { conversation: "kept" as const } : {}),
          now: false,
          seen: seenOf(rows.at(-1)?.message.id, queue),
        };
      }),

    rewindTo: (point, files) =>
      Effect.gen(function* () {
        const { id: threadId } = point.thread;
        const rt = yield* getRuntime(threadId);
        const admitted = Effect.gen(function* () {
          const thread = yield* store.getThread(threadId);
          const refused = yield* rewindRefusal(rt, thread);
          if (refused !== undefined)
            return yield* new InvalidState({ message: refused, threadId, status: rt.status });
          const last = (yield* store.lastMessages(threadId, 1)).at(-1)?.id;
          if (seenOf(last, rt.queue) !== point.seen)
            return yield* new InvalidState({ message: WENT_ON, threadId, status: rt.status });
          return thread;
        });
        yield* locked(rt, admitted);
        yield* stopSession(rt, "rewind");
        yield* locked(
          rt,
          Effect.gen(function* () {
            const thread = yield* admitted;
            if (files !== undefined) yield* files.put;
            const { from, session, conversation } = point;
            if (from !== undefined) {
              yield* feedLocked(
                rt,
                publishRemoved(
                  { store, hub },
                  threadId,
                  Effect.gen(function* () {
                    const now = yield* Clock.currentTimeMillis;
                    yield* store.rewindThread(threadId, {
                      ...from,
                      cwd: thread.checkout.path,
                      inclusive: true,
                      resumeAt: session?.resumeAt,
                      dropsWaiting: true,
                      ...(conversation === "retold"
                        ? { retold: retoldMessage("rewind", now) }
                        : {}),
                    });
                    rt.open.clear();
                    yield* replaceFeed(rt);
                  }),
                ),
              ).pipe(Effect.tapError(() => files?.back ?? Effect.void));
              rt.lostSession = undefined;
              rt.stopNote = undefined;
            }
            rt.queue = [];
            rt.launch = undefined;
            rt.inFlight = undefined;
            yield* syncQueue(rt);
            yield* forgetWait(rt);
            const settled = yield* store.updateThread(
              threadId,
              ({ lastError: _failed, limitWait: _wait, limitCleared: _cleared, ...rest }) => rest,
            );
            yield* publishUpsert(settled);
            if (files !== undefined)
              yield* notifyObservers(threadId, "onFilesRestored", (observer) =>
                observer.onFilesRestored?.(settled),
              );
            yield* setStatus(rt, "cold");
          }),
        ).pipe(
          Effect.onError(() =>
            locked(
              rt,
              Effect.suspend(() =>
                rt.session === undefined &&
                !rt.closing &&
                rt.status !== "starting" &&
                rt.status !== "running"
                  ? setStatus(rt, "cold")
                  : Effect.void,
              ),
            ),
          ),
        );
      }),
  };
};

/** The `ThreadRuntimes` methods that go back to an earlier message of a thread, or on from one. */
export const makePastMethods = (deps: HistoryMethodsDeps & ThreadPointsDeps) => ({
  ...makeHistoryMethods(deps),
  ...makePointMethods(deps),
});

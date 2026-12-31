import {
  type AgentEvent,
  AgentUnavailable,
  type GramUIMessage,
  InvalidState,
  LOCAL_HOST_ID,
  type MessageId,
  SIDE_CHAT_KEPT,
  type SideChatEvent,
  type SideChatMessage,
  type SideChatStatus,
  sessionHostOf,
  type Thread,
  ThreadId,
  type ThreadNotFound,
  type TurnEndEvent,
  type TurnId,
  type UsageSummary,
} from "@gram/contracts";
import { type AgentSession, readOnlyRefusal } from "@gram/agents";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberMap from "effect/FiberMap";
import * as PubSub from "effect/PubSub";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { randomUUID } from "node:crypto";
import { type EventHubShape, isThreadRemoved } from "../events/event-hub.ts";
import type { SideAnswerUse, StoredSideChat } from "../persistence/side-chats.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { untrustedTreeOf } from "../settings/folder-trust.ts";
import type { AgentHosts } from "./agent-hosts.ts";
import type { ResumeOptions } from "./history-plans.ts";
import { MessageAccumulator } from "./message-accumulator.ts";
import { AWAITS_MACHINE } from "./runtime-state.ts";
import type { SessionPolicies } from "./session-policy.ts";
import {
  looksOf,
  renderEarlier,
  renderSince,
  saidIn,
  SIDE_CHAT_INSTRUCTIONS,
  SIDE_CHAT_MESSAGES,
  sideChatPrompt,
  sideChatStart,
  unseenBy,
} from "./side-chat-context.ts";

/** How long a side chat's session stays open after an answer, for the next question to go fast. */
export const SIDE_CHAT_IDLE: Duration.Input = "5 minutes";
/** How often an answer under way is sent to those who watch it. */
export const SIDE_CHAT_EVERY: Duration.Input = "80 millis";
const STOP_WITHIN: Duration.Input = "5 seconds";

const CUT_OFF = "Gram closed before this was answered. Ask again.";
const ANSWERING = "The side chat is still answering.";
const SERVER_THREAD = "This thread runs on a server. Open it there to ask about it.";
const MOVED_THREAD = "This thread moved to another Gram. Ask about it there.";
const DREAM_THREAD = "A memory update has no side chat.";

/** Questions beside a thread, answered by a read-only session of their own. */
export interface SideChatsShape {
  /** The side chat as it stands, then each change to it. */
  watch(threadId: ThreadId): Stream.Stream<SideChatEvent, ThreadNotFound>;
  /** Takes the question and answers it in the background, whatever the thread is doing. */
  ask(
    threadId: ThreadId,
    question: { readonly text: string; readonly about?: string | undefined },
  ): Effect.Effect<void, ThreadNotFound | InvalidState>;
  /** Stops the answer under way, keeping what it said. */
  stop(threadId: ThreadId): Effect.Effect<void, ThreadNotFound>;
  /** Forgets the side chat and ends its session. */
  clear(threadId: ThreadId): Effect.Effect<void, ThreadNotFound>;
  /** The threads whose side chat is answering. */
  readonly answering: () => ReadonlyArray<ThreadId>;
  /** Ends every session, as the server stops. */
  readonly shutdown: Effect.Effect<void>;
}

export interface SideChatsDeps {
  readonly store: Pick<
    ThreadStoreShape,
    | "getThread"
    | "lastMessages"
    | "turnMessages"
    | "listProjects"
    | "sideChat"
    | "saveSideChat"
    | "bookSideAnswer"
  >;
  readonly hub: Pick<EventHubShape, "internalEvents" | "publishOwn">;
  readonly hosts: AgentHosts["Service"];
  /** Whether a session may open for the thread now, as its own sessions are asked. */
  readonly admitted: SessionPolicies["admitted"];
  /** The turn the thread is running. */
  readonly turnOf: (threadId: ThreadId) => TurnId | undefined;
}

interface OpenSession {
  readonly live: AgentSession;
  readonly scope: Scope.Closeable;
  readonly as: string;
  cost: number;
  paid: number;
}

interface Answer {
  readonly id: string;
  readonly at: number;
  readonly parts: Map<MessageId, MessageAccumulator>;
  readonly ended: Deferred.Deferred<SideChatMessage["ended"]>;
  changed: boolean;
  usage: UsageSummary | undefined;
  costUsd: number | undefined;
}

interface Ready {
  readonly live: AgentSession;
  readonly seen: string | undefined;
  readonly told: Partial<Pick<Parameters<typeof sideChatPrompt>[0], "whole" | "since" | "earlier">>;
}

interface Side {
  readonly threadId: ThreadId;
  readonly events: PubSub.PubSub<SideChatEvent>;
  readonly lock: Semaphore.Semaphore;
  messages: ReadonlyArray<SideChatMessage>;
  status: SideChatStatus;
  stored: StoredSideChat["session"];
  seen: string | undefined;
  session: OpenSession | undefined;
  answer: Answer | undefined;
}

const placeOf = (thread: Thread): string =>
  JSON.stringify([
    thread.model.agent,
    thread.model.profileId ?? null,
    sessionHostOf(thread),
    thread.checkout.path,
  ]);

const openedAs = (thread: Thread): string =>
  JSON.stringify([placeOf(thread), thread.model, thread.additionalDirectories ?? []]);

/** Why nothing can be asked beside `thread`, or `undefined` when it can. */
export const sideChatRefusal = (thread: Thread): string | undefined =>
  thread.role === "dream"
    ? DREAM_THREAD
    : thread.sentTo !== undefined
      ? SERVER_THREAD
      : thread.transferredTo !== undefined
        ? MOVED_THREAD
        : thread.awaitingMachine !== undefined
          ? AWAITS_MACHINE
          : readOnlyRefusal(thread.model.agent);

const howEnded = (event: typeof TurnEndEvent.Type): SideChatMessage["ended"] =>
  event.reason === "completed"
    ? undefined
    : event.reason === "interrupted"
      ? { kind: "stopped" }
      : { kind: "failed", message: event.error ?? "The agent ended without an answer." };

const usageOf = (event: Extract<AgentEvent, { type: "usage" }>): UsageSummary => ({
  tokens: event.tokens,
  ...(event.partial === undefined ? {} : { partial: event.partial }),
  ...(event.telemetryVersion === undefined ? {} : { telemetryVersion: event.telemetryVersion }),
});

const sameOf = <A>(values: ReadonlyArray<A>): A | undefined =>
  values.every((value) => value === values[0]) ? values[0] : undefined;

const useOf = (
  answer: Answer,
  thread: Thread,
  endedAt: number,
  reason: SideAnswerUse["reason"],
): SideAnswerUse => {
  const said = [...answer.parts.values()]
    .map((part) => part.snapshot().metadata)
    .filter((metadata) => metadata?.parentToolUseId === undefined);
  const models = said.flatMap((metadata) => (metadata?.model ? [metadata.model] : []));
  const ids = said.map((metadata) => metadata?.agentMessageIds);
  return {
    id: answer.id,
    threadId: thread.id,
    startedAt: answer.at,
    endedAt,
    reason,
    usage: answer.usage,
    agent: thread.model.agent,
    model: models.length === said.length ? sameOf(models) : undefined,
    modelConflict: new Set(models).size > 1,
    sourceSession: sameOf(said.map((metadata) => metadata?.agentSessionId)),
    ...(ids.length === 0 || ids.includes(undefined)
      ? {}
      : { nativeIds: [...new Set(ids.flatMap((each) => each ?? []))] }),
  };
};

const answered = (answer: Answer): SideChatMessage => {
  const parts: ReadonlyArray<GramUIMessage["parts"]> = [...answer.parts.values()].map(
    (each) => each.snapshot().parts,
  );
  const looks = parts.flatMap(looksOf);
  return {
    id: answer.id,
    role: "assistant",
    text: parts
      .map(saidIn)
      .filter((text) => text !== "")
      .join("\n\n"),
    ...(looks.length === 0 ? {} : { looks }),
    at: answer.at,
  };
};

/**
 * The side chats, one a thread. Each has an agent session of its own, forked from the thread's at
 * the last turn it finished and told in words what happened since, so a question never waits for the
 * thread's agent and never reaches it. The session can only read (`OpenSessionOptions.readOnly`).
 */
export const makeSideChats = ({ store, hub, hosts, admitted, turnOf }: SideChatsDeps) =>
  Effect.gen(function* () {
    const root = yield* Effect.scope;
    const sides = new Map<ThreadId, Side>();
    const loading = yield* Semaphore.make(1);
    const answers = yield* FiberMap.make<ThreadId>();
    const idle = yield* FiberMap.make<ThreadId>();
    let stopping = false;

    const load = (threadId: ThreadId) =>
      loading.withPermit(
        Effect.gen(function* () {
          const known = sides.get(threadId);
          if (known !== undefined) return known;
          yield* store.getThread(threadId);
          const kept = yield* store.sideChat(threadId);
          const messages = kept?.messages ?? [];
          const last = messages.at(-1);
          const side: Side = {
            threadId,
            events: yield* PubSub.unbounded<SideChatEvent>(),
            lock: yield* Semaphore.make(1),
            messages:
              last?.role === "user"
                ? [
                    ...messages,
                    {
                      id: randomUUID(),
                      role: "assistant",
                      text: "",
                      ended: { kind: "failed", message: CUT_OFF },
                      at: last.at,
                    },
                  ]
                : messages,
            status: "idle",
            stored: kept?.session,
            seen: kept?.seen,
            session: undefined,
            answer: undefined,
          };
          sides.set(threadId, side);
          return side;
        }),
      );

    const stateOf = (side: Side) =>
      store.getThread(side.threadId).pipe(
        Effect.map((thread): SideChatEvent => {
          const unavailable = sideChatRefusal(thread);
          return {
            type: "state",
            messages:
              side.answer === undefined ? side.messages : [...side.messages, answered(side.answer)],
            status: side.status,
            ...(unavailable === undefined ? {} : { unavailable }),
          };
        }),
      );
    const tell = (side: Side) =>
      stateOf(side).pipe(
        Effect.flatMap((state) => PubSub.publish(side.events, state)),
        Effect.ignore,
      );
    const keep = (side: Side) =>
      store.saveSideChat(side.threadId, {
        messages: side.messages,
        ...(side.stored === undefined ? {} : { session: side.stored }),
        ...(side.seen === undefined ? {} : { seen: side.seen }),
      });

    const endSession = (side: Side) =>
      Effect.suspend(() => {
        const open = side.session;
        side.session = undefined;
        return open === undefined ? Effect.void : Scope.close(open.scope, Exit.void);
      });

    const handle = (side: Side, thread: Thread, event: AgentEvent, live: AgentSession) =>
      Effect.gen(function* () {
        const answer = side.answer;
        switch (event.type) {
          case "identity":
            side.stored = {
              id: event.agentSessionId,
              agent: thread.model.agent,
              ...(event.codexHome === undefined ? {} : { codexHome: event.codexHome }),
              place: placeOf(thread),
            };
            return;
          case "chunk": {
            if (answer === undefined) return;
            const at = answer.parts.get(event.messageId) ?? new MessageAccumulator(event.messageId);
            answer.parts.set(event.messageId, at);
            at.apply(event.chunk);
            answer.changed = true;
            return;
          }
          case "request":
            yield* live
              .respond(
                event.request.id,
                event.request.kind === "question"
                  ? { kind: "question", answers: {} }
                  : event.request.kind === "plan"
                    ? { kind: "plan", decision: "reject" }
                    : { kind: "approval", decision: "deny", scope: "once" },
              )
              .pipe(Effect.ignore);
            return;
          case "usage":
            if (side.session?.live === live && event.costUsd !== undefined) {
              const { paid } = side.session;
              side.session.cost = event.costUsd;
              if (answer !== undefined)
                answer.costUsd = event.costUsd < paid ? event.costUsd : event.costUsd - paid;
            }
            if (answer !== undefined) answer.usage = usageOf(event);
            return;
          case "turnEnd":
            if (answer === undefined) return;
            yield* Deferred.succeed(answer.ended, howEnded(event));
            return;
          case "ended":
            if (answer !== undefined)
              yield* Deferred.succeed(answer.ended, { kind: "failed", message: event.reason });
            if (side.session?.live === live) yield* Effect.forkIn(endSession(side), root);
            return;
          default:
            return;
        }
      });

    const openWith = (side: Side, thread: Thread, resume: ResumeOptions) =>
      Effect.gen(function* () {
        const host = yield* hosts.get(thread.model.agent);
        const projects = yield* store.listProjects;
        const scope = yield* Scope.fork(root);
        const held = thread.profile?.commands === "none";
        return yield* host
          .open({
            threadId: ThreadId.make(`side-${thread.id}-${randomUUID().slice(0, 8)}`),
            sideOf: thread.id,
            cwd: thread.checkout.path,
            model: thread.model,
            permissionMode: "default",
            audience: "plain",
            readOnly: true,
            ...(held ? { commands: "none" as const } : {}),
            confineWrites: true,
            noBlockingAsk: true,
            browser: false,
            instructions: SIDE_CHAT_INSTRUCTIONS,
            ...(thread.additionalDirectories === undefined || held
              ? {}
              : { additionalDirectories: thread.additionalDirectories }),
            ...(untrustedTreeOf(thread, projects) ? { untrustedTree: true } : {}),
            ...resume,
          })
          .pipe(
            Effect.tap((live) =>
              Effect.gen(function* () {
                side.session = { live, scope, as: openedAs(thread), cost: 0, paid: 0 };
                yield* live.events.pipe(
                  Stream.runForEach((event) => handle(side, thread, event, live)),
                  Effect.forkIn(scope),
                );
              }),
            ),
            Scope.provide(scope),
            Effect.onExit((exit) =>
              Exit.isSuccess(exit) ? Effect.void : Scope.close(scope, Exit.void),
            ),
          );
      });

    const orElse =
      <A>(what: string, side: Side, next: Effect.Effect<A, AgentUnavailable>) =>
      (tried: Effect.Effect<A, AgentUnavailable>) =>
        tried.pipe(
          Effect.catch((error) =>
            Effect.logInfo(what).pipe(
              Effect.annotateLogs({ threadId: side.threadId, reason: error.reason ?? "" }),
              Effect.andThen(next),
            ),
          ),
        );

    const sessionFor = (side: Side, thread: Thread) =>
      Effect.gen(function* () {
        const messages = yield* store.lastMessages(side.threadId, SIDE_CHAT_MESSAGES);
        const turn = turnOf(side.threadId);
        const now = new Set(
          turn === undefined
            ? []
            : (yield* store.turnMessages(side.threadId, turn)).map((message) => message.id),
        );
        const since = renderSince(unseenBy(messages, side.seen));
        const seen = messages.findLast((message) => !now.has(message.id))?.id;
        const knows = (live: AgentSession): Ready => ({ live, seen, told: { since } });
        const open = side.session;
        if (open !== undefined && open.as === openedAs(thread)) return knows(open.live);
        yield* endSession(side);

        const start = sideChatStart(messages, (id) => now.has(id));
        const earlier = renderEarlier(side.messages.slice(0, -1));
        const fresh = openWith(side, thread, {}).pipe(
          Effect.map((live): Ready => ({ live, seen, told: { whole: start.whole, earlier } })),
        );
        const source = thread.agentSessionUnused === true ? undefined : thread.agentSessionId;
        const forked =
          source === undefined || start.forkAt === undefined
            ? fresh
            : openWith(side, thread, {
                resumeId: source,
                fork: true,
                resumeAt: start.forkAt,
                ...(thread.codexHome === undefined ? {} : { codexHome: thread.codexHome }),
              }).pipe(
                Effect.map((live): Ready => ({
                  live,
                  seen,
                  told: { since: start.since, earlier },
                })),
                orElse("side chat: couldn't fork the thread's session", side, fresh),
              );
        const own = side.stored;
        if (own === undefined || own.place !== placeOf(thread)) return yield* forked;
        return yield* openWith(side, thread, {
          resumeId: own.id,
          ...(own.codexHome === undefined ? {} : { codexHome: own.codexHome }),
        }).pipe(Effect.map(knows), orElse("side chat: couldn't resume its session", side, forked));
      });

    const answerWith = (side: Side, answer: Answer, question: SideChatMessage) =>
      Effect.gen(function* () {
        const thread = yield* store.getThread(side.threadId);
        yield* admitted(thread);
        const { live, seen, told } = yield* sessionFor(side, thread);
        side.seen = seen;
        side.status = "answering";
        if (side.session !== undefined) side.session.paid = side.session.cost;
        yield* tell(side);
        yield* live.send({
          text: sideChatPrompt({ question: question.text, about: question.about, ...told }),
        });
        return yield* Deferred.await(answer.ended);
      }).pipe(
        Effect.raceFirst(Deferred.await(answer.ended)),
        Effect.catch((error) =>
          Effect.succeed<SideChatMessage["ended"]>({
            kind: "failed",
            message: error instanceof AgentUnavailable ? error.message : "The thread is gone.",
          }),
        ),
        Effect.catchDefect((defect) =>
          Effect.logWarning("side chat: an answer failed").pipe(
            Effect.annotateLogs({
              threadId: side.threadId,
              cause: Cause.pretty(Cause.die(defect)),
            }),
            Effect.as<SideChatMessage["ended"]>({
              kind: "failed",
              message: "The question didn't reach the agent. Ask again.",
            }),
          ),
        ),
      );

    const showing = (side: Side, answer: Answer) =>
      Effect.suspend(() => {
        if (!answer.changed) return Effect.void;
        answer.changed = false;
        return PubSub.publish(side.events, { type: "message", message: answered(answer) });
      }).pipe(Effect.repeat(Schedule.spaced(SIDE_CHAT_EVERY)));

    const book = (
      side: Side,
      thread: Thread,
      answer: Answer,
      exit: Exit.Exit<SideChatMessage["ended"]>,
    ) =>
      Effect.gen(function* () {
        if (answer.usage === undefined && answer.parts.size === 0) return;
        const ended = Exit.isSuccess(exit) ? exit.value : { kind: "stopped" as const };
        const reason =
          ended === undefined ? "completed" : ended.kind === "stopped" ? "interrupted" : "error";
        const now = yield* Clock.currentTimeMillis;
        yield* store.bookSideAnswer(useOf(answer, thread, now, reason));
        if (answer.usage !== undefined)
          yield* hub.publishOwn({
            type: "sideChat.used",
            threadId: thread.id,
            answerId: answer.id,
            startedAt: answer.at,
            tokens: answer.usage.tokens,
            ...(answer.costUsd === undefined ? {} : { costUsd: answer.costUsd }),
          });
      }).pipe(
        Effect.catchDefect((defect) =>
          Effect.logWarning("side chat: couldn't record what an answer used").pipe(
            Effect.annotateLogs({
              threadId: side.threadId,
              cause: Cause.pretty(Cause.die(defect)),
            }),
          ),
        ),
      );

    const settle = (side: Side, answer: Answer, ended: SideChatMessage["ended"]) =>
      side.lock.withPermit(
        Effect.gen(function* () {
          if (side.answer !== answer) return;
          side.messages = [
            ...side.messages,
            { ...answered(answer), ...(ended === undefined ? {} : { ended }) },
          ].slice(-SIDE_CHAT_KEPT);
          side.answer = undefined;
          side.status = "idle";
          yield* keep(side);
          yield* tell(side);
          yield* FiberMap.run(
            idle,
            side.threadId,
            Effect.sleep(SIDE_CHAT_IDLE).pipe(Effect.andThen(endSession(side))),
          );
        }),
      );

    const loaded = (threadId: ThreadId) => sides.get(threadId);

    const stop = (threadId: ThreadId) =>
      Effect.gen(function* () {
        const side = loaded(threadId);
        const answer = side?.answer;
        if (side === undefined || answer === undefined) return;
        const live = side.status === "answering" ? side.session?.live : undefined;
        if (live !== undefined)
          yield* live.interrupt.pipe(
            Effect.andThen(Deferred.await(answer.ended)),
            Effect.timeoutOption(STOP_WITHIN),
            Effect.ignore,
          );
        if (yield* Deferred.succeed(answer.ended, { kind: "stopped" })) yield* endSession(side);
      });

    const forget = (side: Side) =>
      Effect.gen(function* () {
        yield* FiberMap.remove(answers, side.threadId);
        yield* FiberMap.remove(idle, side.threadId);
        yield* endSession(side);
      });

    yield* hub.internalEvents(isThreadRemoved, "side chats").pipe(
      Stream.runForEach(({ threadId }) =>
        Effect.suspend(() => {
          const side = loaded(threadId);
          sides.delete(threadId);
          return side === undefined ? Effect.void : forget(side);
        }),
      ),
      Effect.forkScoped,
    );

    const shape: SideChatsShape = {
      watch: (threadId) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const side = yield* load(threadId);
            const changes = yield* PubSub.subscribe(side.events);
            return Stream.concat(
              Stream.fromEffect(stateOf(side)),
              Stream.fromSubscription(changes),
            );
          }),
        ),
      ask: (threadId, { text, about }) =>
        Effect.gen(function* () {
          const side = yield* load(threadId);
          yield* side.lock.withPermit(
            Effect.gen(function* () {
              const thread = yield* store.getThread(threadId);
              const refused = sideChatRefusal(thread);
              if (refused !== undefined || side.answer !== undefined || stopping)
                return yield* new InvalidState({ message: refused ?? ANSWERING, threadId });
              yield* FiberMap.remove(idle, threadId);
              const now = yield* Clock.currentTimeMillis;
              const question: SideChatMessage = {
                id: randomUUID(),
                role: "user",
                text,
                ...(about === undefined || about.trim() === "" ? {} : { about }),
                at: now,
              };
              const answer: Answer = {
                id: randomUUID(),
                at: now,
                parts: new Map(),
                ended: yield* Deferred.make<SideChatMessage["ended"]>(),
                changed: false,
                usage: undefined,
                costUsd: undefined,
              };
              side.messages = [...side.messages, question];
              side.answer = answer;
              side.status = "starting";
              yield* keep(side);
              yield* tell(side);
              yield* FiberMap.run(
                answers,
                threadId,
                Effect.scoped(
                  Effect.gen(function* () {
                    yield* Effect.forkScoped(showing(side, answer));
                    return yield* answerWith(side, answer, question);
                  }),
                ).pipe(
                  Effect.onExit((exit) => book(side, thread, answer, exit)),
                  Effect.flatMap((ended) => settle(side, answer, ended)),
                ),
              );
            }),
          );
        }),
      stop,
      clear: (threadId) =>
        Effect.gen(function* () {
          const side = loaded(threadId);
          if (side === undefined) return yield* store.saveSideChat(threadId, undefined);
          yield* side.lock.withPermit(
            Effect.gen(function* () {
              yield* forget(side);
              const own = side.stored;
              side.messages = [];
              side.answer = undefined;
              side.status = "idle";
              side.stored = undefined;
              side.seen = undefined;
              yield* store.saveSideChat(threadId, undefined);
              yield* tell(side);
              if (own === undefined) return;
              const thread = yield* store.getThread(threadId).pipe(Effect.option);
              const host = yield* hosts.get(own.agent).pipe(Effect.option);
              if (thread._tag === "None" || host._tag === "None") return;
              if (sessionHostOf(thread.value) !== LOCAL_HOST_ID) return;
              const { deleteSession } = host.value;
              if (deleteSession === undefined) return;
              yield* deleteSession({
                cwd: thread.value.checkout.path,
                agentSessionId: own.id,
              }).pipe(Effect.ignore, Effect.forkIn(root));
            }),
          );
        }),
      answering: () =>
        [...sides.values()].flatMap((side) => (side.answer === undefined ? [] : [side.threadId])),
      shutdown: Effect.gen(function* () {
        stopping = true;
        yield* FiberMap.clear(answers);
        yield* FiberMap.clear(idle);
        yield* Effect.forEach([...sides.values()], endSession, {
          concurrency: "unbounded",
          discard: true,
        });
      }),
    };
    return shape;
  });

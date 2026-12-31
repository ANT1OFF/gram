import type { AgentKind, AgentUnavailable, Thread } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { EventHubShape } from "../events/event-hub.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { ResumeOptions, ResumePlans } from "./history-plans.ts";
import type { Runtime } from "./runtime-state.ts";
import { type ConversationLost, conversationLostNotice } from "./session-arrival.ts";
import type { TurnLifecycle } from "./turn-lifecycle.ts";

const forkedWithoutSession = ({ forkedFrom }: Thread) =>
  forkedFrom?.threadId === undefined ? {} : { forkedFrom: { threadId: forkedFrom.threadId } };

const unused = (thread: Thread): Thread => ({
  ...thread,
  agentSessionUnused: true,
  ...forkedWithoutSession(thread),
});

const withoutSession = (thread: Thread, branching: boolean): Thread => {
  const {
    agentSessionId: _id,
    agentSessionUnused: _unused,
    codexHome: _home,
    rewoundTo: _rewound,
    forkedFrom: _forked,
    ...rest
  } = thread;
  return {
    ...rest,
    ...forkedWithoutSession(thread),
    ...(branching && rest.branchedAt !== undefined
      ? { branchedAt: { ...rest.branchedAt, conversation: "retold" as const } }
      : {}),
  };
};

const NOT_THERE =
  /\bno (?:conversation|rollout|message|turn|session) found\b|\bturn \S+ isn't in thread\b|\b(?:conversation|message|turn|session|thread)(?: id)?(?: \S+)? (?:was )?not found\b/i;

const saysNotThere = ({ reason, message }: AgentUnavailable) =>
  reason === "session-not-found" ||
  ((reason === undefined || reason === "startup-failed") && NOT_THERE.test(message));

/**
 * Opens a new session where the thread's own is gone, or can't be taken up at the point its branch
 * or rewind keeps, and gives it the turns the thread still has. Any other failure is the thread's.
 */
export const makeOpenAnew =
  ({
    store,
    hub,
    publishUpsert,
    resumeOptions,
    seed,
  }: {
    readonly store: ThreadStoreShape;
    readonly hub: Pick<EventHubShape, "publish">;
    readonly publishUpsert: TurnLifecycle["publishUpsert"];
    readonly resumeOptions: ResumePlans["resumeOptions"];
    readonly seed: (rt: Runtime, agent: AgentKind) => Effect.Effect<string | undefined>;
  }) =>
  <S, R>(
    rt: Runtime,
    thread: Thread,
    resume: ResumeOptions,
    open: (options: ResumeOptions) => Effect.Effect<S, AgentUnavailable, R>,
    error: AgentUnavailable,
  ) =>
    Effect.gen(function* () {
      const gone =
        error.reason === "session-not-found" &&
        resume.resumeId !== undefined &&
        resume.fork !== true &&
        resume.resumeAt === undefined &&
        resume.resumeId === thread.agentSessionId;
      const atPoint =
        resume.resumeId !== undefined &&
        (resume.fork === true || resume.resumeAt !== undefined) &&
        saysNotThere(error);
      if (!gone && !atPoint) return yield* error;
      const without = (from: Thread) =>
        gone ? unused(from) : withoutSession(from, resume.fork === true);
      const update = store.updateThread(rt.threadId, without).pipe(Effect.orDie);
      const opened = gone ? yield* update : without(thread);
      if (gone) yield* publishUpsert(opened);
      const session = yield* open(yield* resumeOptions(opened, undefined)).pipe(
        Effect.mapError((failed) => (gone ? failed : error)),
      );
      if (!gone) yield* publishUpsert(yield* update);
      if (!(yield* store.hasMessages(rt.threadId))) return { session };
      const lost = yield* seed(rt, thread.model.agent);
      const conversationLost: ConversationLost = lost === undefined ? "empty" : "rebuilt";
      yield* Effect.logWarning("an agent's conversation couldn't be resumed").pipe(
        Effect.annotateLogs({ threadId: rt.threadId, seeded: lost !== undefined }),
      );
      yield* hub.publish(conversationLostNotice(thread.model.agent, rt.threadId, conversationLost));
      return { session, lost, conversationLost };
    });

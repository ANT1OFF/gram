import { stopNote } from "@gram/agents";
import type { AgentKind, GramUIMessage } from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { referencedAttachments } from "../attachments/attachments.ts";
import { fromStoredMessages } from "../orchestration/transcripts.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { Runtime } from "./runtime-state.ts";
import {
  HANDOFF_MESSAGE_MAX_CHARS,
  HANDOFF_TURNS_TOKENS,
  renderBehindSession,
  renderLostSession,
  renderMovedSession,
  renderRecentTurns,
  renderRetoldSession,
  renderStoppedInput,
} from "./switch-handoff.ts";

/** How many of a thread's last messages a session that lost its conversation is given from. */
export const LOST_SESSION_MESSAGES = 200;

/**
 * A thread's recent turns as a session that doesn't have its conversation reads them, or
 * `undefined` when there are none. Input not yet sent to an agent (the queue, a launch, an input on
 * its way) is left out: it follows as itself. Reads the last `LOST_SESSION_MESSAGES` messages and
 * the first, never all.
 */
export const recentTurnsOf = (
  store: Pick<ThreadStoreShape, "listQueue" | "lastMessages" | "firstMessages">,
  rt: Pick<Runtime, "threadId" | "launch" | "inFlight">,
  budgetTokens = HANDOFF_TURNS_TOKENS,
) =>
  Effect.gen(function* () {
    const unsent = new Set<string>(
      (yield* store.listQueue(rt.threadId)).map((item) => item.id as string),
    );
    for (const item of [rt.launch, rt.inFlight]) if (item !== undefined) unsent.add(item.id);
    const last = yield* store.lastMessages(rt.threadId, LOST_SESSION_MESSAGES);
    const first = yield* store.firstMessages(rt.threadId, 1);
    const messages = [
      ...first.filter((message) => !last.some((each) => each.id === message.id)),
      ...last,
    ].filter((message) => !unsent.has(message.id));
    const turns = renderRecentTurns(
      fromStoredMessages(messages.map((message, seq) => ({ seq, message }))),
      budgetTokens,
      "this thread",
    );
    return turns.kept === 0 ? undefined : turns.text;
  });

const contextOf = (
  store: Pick<ThreadStoreShape, "listQueue" | "lastMessages" | "firstMessages">,
  rt: Pick<Runtime, "threadId" | "launch" | "inFlight">,
  render: (turns: string) => string,
) =>
  recentTurnsOf(store, rt).pipe(
    Effect.map((turns) => (turns === undefined ? undefined : render(turns))),
    Effect.catchCause((cause) =>
      Effect.logWarning("couldn't read a thread's recent turns for its new session").pipe(
        Effect.annotateLogs({ threadId: rt.threadId, cause: Cause.pretty(cause) }),
        Effect.as(undefined),
      ),
    ),
  );

/** Renders a lost or moved session's recovery preamble from its recent turns, logging read failures. */
export const lostSessionContextOf = (
  store: Pick<ThreadStoreShape, "listQueue" | "lastMessages" | "firstMessages">,
  rt: Pick<Runtime, "threadId" | "launch" | "inFlight">,
  agent: AgentKind,
  movedFrom?: string,
) =>
  contextOf(store, rt, (turns) =>
    movedFrom === undefined
      ? renderLostSession(agent, turns)
      : renderMovedSession(agent, turns, movedFrom),
  );

/** `lostSessionContextOf` for the new session of a branch or a rewind. */
export const retoldContextOf = (
  store: Pick<ThreadStoreShape, "listQueue" | "lastMessages" | "firstMessages">,
  rt: Pick<Runtime, "threadId" | "launch" | "inFlight">,
  agent: AgentKind,
) => contextOf(store, rt, (turns) => renderRetoldSession(agent, turns));

/** An input stopped before it was sent (`Turn.stoppedLaunch`): only such a one has its turn's end on itself. */
export const isStoppedLaunch = ({ role, metadata }: GramUIMessage) =>
  role === "user" &&
  metadata?.turnEnd?.reason === "interrupted" &&
  !metadata.agentMessageIds?.length;

const stoppedLaunchOf = (
  store: Pick<ThreadStoreShape, "lastTurn" | "turnMessages">,
  threadId: Runtime["threadId"],
) =>
  Effect.gen(function* () {
    const last = yield* store.lastTurn(threadId);
    if (last?.reason !== "interrupted") return;
    const input = (yield* store.turnMessages(threadId, last.id)).find(isStoppedLaunch);
    if (input === undefined) return;
    const [said] = fromStoredMessages([{ seq: 0, message: input }]);
    return {
      turnId: last.id,
      text: said?.text ?? "",
      attachments: [...referencedAttachments([input])].map((path) => ({ path })),
    };
  });

type StoppedLaunch = NonNullable<Effect.Success<ReturnType<typeof stoppedLaunchOf>>>;

/**
 * What the next session reads when the thread's last input was stopped before it was sent: `lost`, or
 * else the recent turns. Those shorten a long input and leave its files out, so they go ahead whole.
 */
export const seedStoppedLaunch = (
  store: Pick<
    ThreadStoreShape,
    "listQueue" | "lastMessages" | "firstMessages" | "lastTurn" | "turnMessages" | "wakeStopOf"
  >,
  rt: Pick<Runtime, "threadId" | "launch" | "inFlight" | "stopNote">,
  agent: AgentKind,
  lost: string | undefined,
  bring: (attachments: StoppedLaunch["attachments"]) => Effect.Effect<void>,
) =>
  Effect.gen(function* () {
    const stopped = yield* stoppedLaunchOf(store, rt.threadId);
    if (stopped === undefined) return lost;
    const { text, attachments, turnId } = stopped;
    if (attachments.length > 0) yield* bring(attachments);
    if (rt.stopNote === undefined && (yield* store.wakeStopOf(rt.threadId)) === turnId)
      rt.stopNote = stopNote({ kind: "user" });
    const turns =
      lost ?? (yield* contextOf(store, rt, (recent) => renderLostSession(agent, recent, true)));
    const whole = renderStoppedInput(
      agent,
      text.length > HANDOFF_MESSAGE_MAX_CHARS ? text : undefined,
      attachments.map(({ path }) => path),
    );
    return turns === undefined || whole === undefined ? (turns ?? whole) : `${whole}\n${turns}`;
  });

/** `lostSessionContextOf` for a session whose conversation came back older than its thread. */
export const behindSessionContextOf = (
  store: Pick<ThreadStoreShape, "listQueue" | "lastMessages" | "firstMessages">,
  rt: Pick<Runtime, "threadId" | "launch" | "inFlight">,
  agent: AgentKind,
) => contextOf(store, rt, (turns) => renderBehindSession(agent, turns));

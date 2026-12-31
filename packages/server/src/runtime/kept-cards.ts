import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type ApprovalRequest,
  InvalidState,
  PendingRequest,
  type PermissionMode,
  RequestAnswer,
  type RequestId,
  RequestNotFound,
  shellCommandOf,
  ThreadId,
  type ThreadNotFound,
  type UserInput,
} from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ActingPerson } from "../embedding/person.ts";
import { saysItsCall } from "../embedding/ask-content.ts";
import type { EventHubShape } from "../events/event-hub.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { reachRefusal } from "./answer-reach.ts";
import { otherAnswerer, withOtherAnswerer } from "./answerer.ts";
import { KEYLESS_ANSWER } from "./card-key.ts";
import { canonical } from "./canonical.ts";
import { PERSON_ONLY_REFUSAL, PersonsAnswer } from "./persons-answer.ts";
import { type GetRuntime, locked, type Runtime } from "./runtime-state.ts";
import type { ThreadRuntimesShape } from "./thread-runtimes-shape.ts";
import { DAY_MS } from "../zone-time.ts";

/** How long a yes to a card from before a restart lets the same call through. */
export const KEPT_YES_MS = DAY_MS;

const DELIVERY = "kept-card-answers";

const KeptAnswer = Schema.Struct({
  threadId: ThreadId,
  request: PendingRequest,
  answer: RequestAnswer,
  at: Schema.Number,
  by: Schema.optionalKey(Schema.String),
  told: Schema.optionalKey(Schema.Literal(true)),
  used: Schema.optionalKey(Schema.Literal(true)),
});
type KeptAnswer = typeof KeptAnswer.Type;

const KeptAnswers = Schema.fromJsonString(Schema.Array(KeptAnswer));
const decode = Schema.decodeUnknownOption(KeptAnswers);
const encode = Schema.encodeSync(KeptAnswers);

export interface KeptAnswersRecordShape {
  readonly read: () => ReadonlyArray<KeptAnswer>;
  readonly write: (answers: ReadonlyArray<KeptAnswer>) => void;
  /** Waits until what was written is kept off this disk too, where this Gram's state is. */
  readonly settled?: Effect.Effect<void>;
}

/** The answers to cards from before a restart, until their agent has them and their yes is used. */
export class KeptAnswersRecord extends Context.Service<KeptAnswersRecord, KeptAnswersRecordShape>()(
  "@gram/server/KeptAnswersRecord",
) {
  /** Kept for this run only. */
  static inMemory(): KeptAnswersRecordShape {
    let held: ReadonlyArray<KeptAnswer> = [];
    return {
      read: () => held,
      write: (answers) => {
        held = answers;
      },
    };
  }

  /** Kept in Gram's data folder. */
  static layer(dataDir: string, settled?: Effect.Effect<void>): Layer.Layer<KeptAnswersRecord> {
    const file = join(dataDir, "kept-card-answers.json");
    return Layer.succeed(KeptAnswersRecord, {
      read: () => {
        try {
          return Option.getOrElse(decode(readFileSync(file, "utf8")), () => []);
        } catch {
          return [];
        }
      },
      write: (answers) => {
        if (answers.length === 0) return rmSync(file, { force: true });
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        writeFileSync(`${file}.tmp`, encode(answers), { mode: 0o600 });
        renameSync(`${file}.tmp`, file);
      },
      ...(settled === undefined ? {} : { settled }),
    });
  }
}

/**
 * Which cards stay when a thread's are cleared: those held from before a restart or a session's end,
 * and while its session lives on past the turn, its helper agents' too (`RequestFields.helper`).
 */
export type CardsKept = "held" | "heldAndHelpers";

export interface KeptCard {
  readonly threadId: ThreadId;
  readonly request: PendingRequest;
}

/**
 * Whether the card raised now stands for one call as it is this moment, with more to it than the
 * card holds: a yes to it is for no other call, so it isn't kept across a restart.
 */
export const OnlyAsItIsNow = Context.Reference<boolean>("@gram/server/OnlyAsItIsNow", {
  defaultValue: () => false,
});

/** The cards among `open` that outlive a restart. */
export const cardsToKeep = (
  open: ReadonlyMap<ThreadId, ReadonlyArray<PendingRequest>>,
): ReadonlyArray<KeptCard> =>
  [...open].flatMap(([threadId, requests]) =>
    requests
      .filter((request) => request.outlives !== undefined)
      .map((request) => ({ threadId, request })),
  );

const callOf = (request: ApprovalRequest): string => {
  const { toolName, input, blockedPath, warnings } = request;
  const wordsShown = toolName.startsWith("mcp__")
    ? [request.title ?? null, request.description ?? null]
    : [];
  const { description: _said, ...exact } = input;
  return JSON.stringify(
    canonical([
      toolName,
      toolName.startsWith("mcp__") ? input : exact,
      blockedPath ?? null,
      warnings ?? [],
      ...wordsShown,
    ]),
  );
};

const because = (message: string | undefined) =>
  message === undefined || message.trim() === "" ? "" : ` They said: ${message.trim()}`;

const wordsFor = ({ request, answer, at }: KeptAnswer, now: number): string => {
  if (request.kind === "question" && answer.kind === "question")
    return request.questions
      .map(
        ({ question }) =>
          `You asked: ${question}\nThe answer: ${(answer.answers[question] ?? []).join(", ") || "(none given)"}`,
      )
      .join("\n\n");
  if (request.kind === "plan" && answer.kind === "plan")
    return answer.decision === "approve"
      ? `The plan you presented was approved. Carry it out.${because(answer.message)}`
      : `The plan you presented was rejected. Revise it.${because(answer.message)}`;
  if (request.kind !== "approval" || answer.kind !== "approval") return "";
  const what = shellCommandOf(request) ?? `${request.toolName} ${JSON.stringify(request.input)}`;
  const shown = what.length > 2000 ? `${what.slice(0, 2000)}…` : what;
  if (answer.decision === "allow" && now - at >= KEPT_YES_MS)
    return `You asked to make this call, and it was allowed, too long ago to count now:\n${shown}\nIf the work still needs it, ask again.`;
  return answer.decision === "allow"
    ? `You asked to make this call, and it was allowed once:\n${shown}\nIf the work still needs it, make exactly that call again now. It goes through without asking.`
    : `You asked to make this call, and it was refused:\n${shown}\nDon't make it. Carry on without it, or say what you need instead.${because(answer.message)}`;
};

/** What the agent reads of the answers it wasn't running to take. */
export const keptAnswersInput = (answers: ReadonlyArray<KeptAnswer>, now: number): UserInput => ({
  text: `This thread stopped while it waited for an answer. The answer has come since. If anything else was running then, check what it left before you repeat it.\n\n${answers
    .map((each) => wordsFor(each, now))
    .join("\n\n")}`,
  author: "server",
  wordsFrom: [],
  wordsBy: [...new Set(answers.map(({ by }) => by ?? null))],
});

const cardOf = ({ threadId, request }: KeptCard) => `${threadId}\u0000${request.id}`;

const refuse = (threadId: ThreadId, message: string) => new InvalidState({ threadId, message });

export interface KeptCardsDeps {
  readonly store: ThreadStoreShape;
  readonly hub: EventHubShape;
  readonly record: KeptAnswersRecordShape;
  /** The cards this boot kept. */
  readonly cards: ReadonlyArray<KeptCard>;
  /** Threads whose session itself lived on: it still waits on its own cards, and takes the answer. */
  readonly survivors: ReadonlySet<ThreadId>;
  readonly getRuntime: GetRuntime;
  readonly noteAnswer: (
    threadId: ThreadId,
    requestId: RequestId,
    answer: RequestAnswer,
  ) => Effect.Effect<void, ThreadNotFound>;
  readonly setMode: (rt: Runtime, mode: PermissionMode) => Effect.Effect<void, ThreadNotFound>;
  readonly requestSystemDelivery: ThreadRuntimesShape["requestSystemDelivery"];
  /** Runs work that takes the thread's lock once whoever holds it is done. */
  readonly later: (threadId: ThreadId, work: Effect.Effect<void>) => Effect.Effect<void>;
}

/**
 * The cards left open by a restart of this server, or by a session that ended with its machine
 * (`hold`). Their agent is gone, so an answer is kept and told to the thread's next session, and a
 * yes lets the same call through once. A thread that starts another turn first has moved on, and
 * its cards are withdrawn.
 */
export const makeKeptCards = ({
  store,
  hub,
  record,
  cards,
  survivors,
  getRuntime,
  noteAnswer,
  setMode,
  requestSystemDelivery,
  later,
}: KeptCardsDeps) => {
  const open = new Map<ThreadId, Set<RequestId>>();
  let answers = record.read();
  const isAnswered = ({ threadId, request }: KeptCard) =>
    answers.some((each) => each.threadId === threadId && each.request.id === request.id);
  for (const card of cards)
    if (!survivors.has(card.threadId) && !isAnswered(card))
      open.set(card.threadId, (open.get(card.threadId) ?? new Set()).add(card.request.id));

  const carrying = new Set<string>();

  const keep = (
    change: (held: ReadonlyArray<KeptAnswer>) => ReadonlyArray<KeptAnswer>,
    whenUnwritten: "undo" | "log",
  ) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const owed = ({ answer, at, told, used }: KeptAnswer) =>
        told !== true ||
        (now - at < KEPT_YES_MS &&
          used !== true &&
          answer.kind === "approval" &&
          answer.decision === "allow");
      const unwritten = yield* Effect.sync(() => {
        const before = answers;
        answers = change(before).filter(owed);
        try {
          record.write(answers);
          return undefined;
        } catch (error) {
          if (whenUnwritten === "undo") answers = before;
          return { error };
        }
      });
      if (unwritten === undefined) {
        if (record.settled !== undefined) yield* record.settled;
        return true;
      }
      yield* Effect.logError("the answers kept for a thread could not be written").pipe(
        Effect.annotateLogs({ reason: String(unwritten.error) }),
      );
      return false;
    });

  const forget = (threadId: ThreadId, requestId: RequestId) => {
    const ids = open.get(threadId);
    if (ids?.delete(requestId) === true && ids.size === 0) open.delete(threadId);
  };

  const untold = (threadId: ThreadId) =>
    answers.filter(
      (each) => each.threadId === threadId && each.told !== true && !carrying.has(cardOf(each)),
    );

  const tell = (threadId: ThreadId): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (open.has(threadId) || untold(threadId).length === 0) return Effect.void;
      let carried: ReadonlyArray<KeptAnswer> = [];
      const land = () => {
        for (const each of carried) carrying.delete(cardOf(each));
      };
      return requestSystemDelivery(threadId, DELIVERY, {
        build: () =>
          Effect.map(Clock.currentTimeMillis, (now) => {
            carried = untold(threadId);
            for (const each of carried) carrying.add(cardOf(each));
            return carried.length === 0 ? undefined : keptAnswersInput(carried, now);
          }),
        accepted: () =>
          Effect.suspend(() => {
            const heard = new Set(carried.map(({ request }) => request.id));
            land();
            return keep(
              (held) =>
                held.map((each) =>
                  each.threadId === threadId && heard.has(each.request.id)
                    ? { ...each, told: true as const }
                    : each,
                ),
              "log",
            );
          }),
        failed: (_turnId, reason) =>
          Effect.sync(land).pipe(
            Effect.andThen(
              Effect.logWarning("an answer to a card from before a restart did not go"),
            ),
            Effect.annotateLogs({ threadId, reason }),
          ),
      }).pipe(
        Effect.catch(() =>
          keep((held) => held.filter((each) => each.threadId !== threadId), "log"),
        ),
        Effect.asVoid,
      );
    });

  const answer = (
    threadId: ThreadId,
    requestId: RequestId,
    given: RequestAnswer,
    shown: string | undefined,
  ) =>
    Effect.gen(function* () {
      const rt = yield* getRuntime(threadId);
      yield* locked(
        rt,
        Effect.gen(function* () {
          const request = (yield* store.listRequests(threadId)).find(({ id }) => id === requestId);
          if (
            request === undefined ||
            open.get(threadId)?.has(requestId) !== true ||
            (shown !== undefined && request.shown !== shown)
          )
            return yield* new RequestNotFound({ threadId, requestId });
          if (shown === undefined && request.shown !== undefined)
            return yield* refuse(threadId, KEYLESS_ANSWER);
          if (request.kind !== given.kind)
            return yield* refuse(threadId, `that request needs a ${request.kind}'s answer`);
          if (request.kind === "question" && request.personOnly && !(yield* PersonsAnswer))
            return yield* refuse(threadId, PERSON_ONLY_REFUSAL);
          if (request.kind === "approval" && given.kind === "approval") {
            const refused =
              given.decision === "allow" && request.allowWithheld !== undefined
                ? request.allowWithheld
                : yield* reachRefusal(request.outlives ?? "anyone", given.decision);
            if (refused !== undefined) return yield* refuse(threadId, refused);
          }
          const by = yield* ActingPerson;
          const { startedBy } = yield* store.getThread(threadId);
          if (given.kind === "plan" && given.decision === "approve")
            yield* setMode(rt, given.mode ?? "acceptEdits");
          const taken: KeptAnswer = {
            threadId,
            request,
            answer: withOtherAnswerer(given, otherAnswerer(by, startedBy)),
            at: yield* Clock.currentTimeMillis,
            ...(by === undefined ? {} : { by }),
          };
          const kept = yield* keep(
            (held) => [
              ...held.filter((each) => each.threadId !== threadId || each.request.id !== requestId),
              taken,
            ],
            "undo",
          );
          if (!kept) return yield* Effect.die(new Error("the answer could not be written down"));
          yield* noteAnswer(threadId, requestId, given);
          forget(threadId, requestId);
          yield* store.removeRequest(threadId, requestId);
          yield* hub.publish({ type: "thread.requestResolved", threadId, requestId });
        }).pipe(Effect.uninterruptible),
      );
      yield* tell(threadId);
    });

  const takeYes = (
    threadId: ThreadId,
    request: ApprovalRequest,
  ): Effect.Effect<{ readonly by?: string } | undefined> =>
    Effect.gen(function* () {
      if (request.allowWithheld !== undefined || request.onDevice !== undefined) return undefined;
      if (!saysItsCall(request)) return undefined;
      const now = yield* Clock.currentTimeMillis;
      const covers = (each: KeptAnswer) =>
        each.threadId === threadId &&
        each.used !== true &&
        now - each.at < KEPT_YES_MS &&
        each.request.kind === "approval" &&
        each.answer.kind === "approval" &&
        each.answer.decision === "allow" &&
        callOf(each.request) === callOf(request);
      if (!answers.some(covers)) return undefined;
      let yes: KeptAnswer | undefined;
      const spent = yield* keep((held) => {
        yes = held.find(covers);
        return held.map((each) => (each === yes ? { ...each, used: true as const } : each));
      }, "undo");
      if (!spent || yes === undefined) return undefined;
      return yes.by === undefined ? {} : { by: yes.by };
    });

  const takeDown = (threadId: ThreadId, requestId: RequestId) =>
    Effect.gen(function* () {
      if (yield* store.removeRequest(threadId, requestId))
        yield* hub.publish({ type: "thread.requestResolved", threadId, requestId });
    });

  const takeAllDown = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const ids = open.get(threadId) ?? [];
      open.delete(threadId);
      for (const requestId of ids) yield* takeDown(threadId, requestId);
    });

  const drop = (threadId: ThreadId) =>
    Effect.gen(function* () {
      yield* takeAllDown(threadId);
      if (answers.some((each) => each.threadId === threadId))
        yield* keep((held) => held.filter((each) => each.threadId !== threadId), "log");
    });

  const withdraw = (threadId: ThreadId) =>
    Effect.gen(function* () {
      yield* takeAllDown(threadId);
      if (untold(threadId).length > 0) yield* later(threadId, tell(threadId));
    });

  return {
    has: (threadId: ThreadId, requestId: RequestId) => open.get(threadId)?.has(requestId) === true,
    /**
     * Takes over the thread's open cards as its session ends under them, when every one of them
     * outlives it: false, taking none, otherwise. Holds the thread's lock.
     */
    hold: (threadId: ThreadId) =>
      Effect.map(store.listRequests(threadId), (requests) => {
        if (requests.length === 0 || requests.some(({ outlives }) => outlives === undefined))
          return false;
        open.set(threadId, new Set(requests.map(({ id }) => id)));
        return true;
      }),
    /**
     * Answers a card held here, and any other by `live`, unless the thread's session ended with
     * the card held while `live` waited its turn: then the next session takes the answer.
     */
    answerOr: (
      threadId: ThreadId,
      requestId: RequestId,
      given: RequestAnswer,
      shown: string | undefined,
      live: () => ReturnType<typeof answer>,
    ) =>
      Effect.suspend(() => {
        const held = () => open.get(threadId)?.has(requestId) === true;
        const here = answer(threadId, requestId, given, shown);
        return held()
          ? here
          : live().pipe(Effect.catch((refused) => (held() ? here : Effect.fail(refused))));
      }),
    answer,
    /** Uses up a yes given to this same call while no agent ran, and says who gave it. */
    takeYes,
    /** The thread began another turn: nothing waits on what it asked before the restart. */
    withdraw,
    /** The thread was stopped or rewound: its cards go, and so do the answers it hasn't used. */
    drop,
    /** Lets go of the thread's cards: they went with its session. */
    forget: (threadId: ThreadId) => void open.delete(threadId),
    /** The agent asked under this id itself again: the card is a live one. */
    raisedAgain: forget,
    /**
     * Withdraws a surviving session's cards that this server itself had raised and waited on, and
     * settles those whose answer was kept as the last run stopped.
     */
    withdrawOrphans: Effect.gen(function* () {
      for (const { threadId, request, answer: given, by } of answers)
        if (cards.some((card) => card.threadId === threadId && card.request.id === request.id)) {
          yield* noteAnswer(threadId, request.id, given).pipe(
            Effect.provideService(ActingPerson, by),
            Effect.ignore,
          );
          yield* takeDown(threadId, request.id);
        }
      for (const { threadId, request } of cards)
        if (survivors.has(threadId) && request.shown === undefined)
          yield* takeDown(threadId, request.id);
    }),
    /** Tells each thread of the answers the last run took and stopped before telling. */
    tellOwed: Effect.suspend(() => keep((held) => held, "log")).pipe(
      Effect.andThen(
        Effect.suspend(() =>
          Effect.forEach(new Set(answers.map(({ threadId }) => threadId)), tell, { discard: true }),
        ),
      ),
    ),
  };
};

export type KeptCards = ReturnType<typeof makeKeptCards>;

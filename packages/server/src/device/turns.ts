import type {
  DeviceId,
  DeviceNoGrant,
  DeviceNoGrantReason,
  DeviceOfferAnswer,
  DeviceRefusalReason,
  QueueItemId,
  SendResult,
  SignedTurnGrant,
  Thread,
  ThreadId,
  TurnId,
  UserInput,
} from "@gram/contracts";
import {
  DEVICE_ASK_WAIT_MS,
  DEVICE_GRANT_TTL_MS,
  DEVICE_QUEUE_WAIT_MOST_MS,
} from "@gram/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ServerConfig } from "../config.ts";
import { ThreadStore, type ThreadStoreShape } from "../persistence/thread-store.ts";
import { othersWrote } from "../persistence/thread-words.ts";
import { QueuedAs } from "../runtime/queued-as.ts";
import { makeQueueItemId } from "../runtime/runtime-state.ts";
import { TurnAnswers } from "../runtime/turn-answers.ts";
import type { Devices, OnlineDevice } from "./devices.ts";
import { turnGrantHolds } from "./keys.ts";
import { LentDevices } from "./service.ts";
import { type TextOfOthers, textsOfOthers } from "./texts-of-others.ts";
import {
  isTyped,
  lastTypedBy,
  type Others,
  othersIn,
  sameTyped,
  typedBy,
  typedParts,
} from "./turn-input.ts";
import { workedFor } from "./worked-for.ts";

/** What a person said yes to for as long as a turn lasts: the apps, and the grant they were asked with. */
export interface AppTask {
  readonly grant: SignedTurnGrant;
  readonly apps: ReadonlySet<string>;
}

/** Why the device refused. `app-cant-start` is `app-unavailable` with its `cantStart`. */
export type DeviceRefusal = DeviceRefusalReason | "app-cant-start";

/** The one turn of a thread that may ask a person's device, and what it may ask with. */
export interface DeviceTurn {
  readonly threadId: ThreadId;
  readonly turnId: TurnId;
  /** Whose messages are all of the turn's input: the device's person, as the front named them. */
  readonly person: string;
  readonly workspace: string;
  readonly deviceId: DeviceId;
  /**
   * The grant of their latest message in the turn. Without one the turn may only ask under a
   * permission the person gave a folder beforehand, which the device alone knows of.
   */
  readonly grant?: SignedTurnGrant | undefined;
  /** How long that message waited in the queue before the turn took it, for a device that counts it. */
  readonly waitedMs?: number | undefined;
  /** Why it has no grant, where it has none. */
  readonly noGrant?: NoDeviceTurn | undefined;
  /**
   * The device takes requests of any thread that works for its person (`DeviceHello.anyThread`), so
   * this one asks in a folder whatever began the turn: with a grant only where their message gave one.
   */
  readonly anyThread?: true | undefined;
  /** Requests the device refused for good in this turn, by what they asked. */
  readonly refused: Map<string, DeviceRefusal>;
  /** The apps open on the device for this turn (`appTask`). */
  appTask?: AppTask | undefined;
}

/**
 * Why a thread's open turn can't ask a computer:
 *
 * - `worker`, `not-their-thread`: no turn of this thread can, for the person who wrote.
 * - `other-input`: another person wrote or did something in the turn.
 * - `untold`: it can't be told who wrote part of what came into the turn, which its thread, and each
 *   worker it starts, then holds from there on. What the thread itself sent a worker isn't part of
 *   that in the worker's report back to it.
 * - `nobody-wrote`: nobody wrote in it, such as one a wake or a report began.
 * - `no-word`: their latest message came without the desktop app's word, as from a browser.
 * - `not-traced`: a message of theirs isn't known here, as one that started the thread or waited while
 *   the server restarted.
 * - `edited`: their latest message was changed while it waited in the queue.
 * - `grant-over`: ten minutes passed since the turn took their message.
 * - `waited-too-long`: their message waited in the queue for longer than counts.
 * - `waited-old-app`: it waited, and their app is from before such messages count for longer.
 * - `declined`: they were offered to lend a folder in this turn, and didn't.
 * - `turn-over`: the thread has no open turn.
 * - the rest: what the app said when they sent the message (`DeviceNoGrantReason`).
 */
export type NoDeviceTurnReason =
  | DeviceNoGrantReason
  | "worker"
  | "not-their-thread"
  | "other-input"
  | "untold"
  | "nobody-wrote"
  | "no-word"
  | "not-traced"
  | "edited"
  | "grant-over"
  | "waited-too-long"
  | "waited-old-app"
  | "declined"
  | "turn-over";

export interface NoDeviceTurn {
  readonly why: NoDeviceTurnReason;
  /** Where in their app the person changes it, as the app worded it. */
  readonly how?: string | undefined;
  /** With `other-input` or `untold`: only what somebody wrote or answered in the turn counts. */
  readonly typedOnly?: true | undefined;
  /** The workspace's texts in the turn that aren't the person's alone. */
  readonly texts?: ReadonlyArray<TextOfOthers> | undefined;
}

export type DeviceStanding =
  | { readonly turn: DeviceTurn; readonly none?: undefined }
  | { readonly turn?: undefined; readonly none: NoDeviceTurn };

export interface DeviceTurnsOptions {
  readonly devices: Pick<Devices, "anyThreadOf" | "list" | "ownedBy" | "standingOf">;
  /** The public origin the person signed in to, which a grant must name. */
  readonly origin: string;
  readonly store: Pick<
    ThreadStoreShape,
    | "firstMessages"
    | "getThread"
    | "getWorkspace"
    | "lastTurn"
    | "listTurns"
    | "textsWithWriters"
    | "threadWords"
    | "turnMessages"
    | "userMessagePage"
  >;
  readonly now?: () => number;
  /** How often a wait checks that its turn may still ask; a second by default. */
  readonly recheckEvery?: Duration.Duration;
}

/** How long a check waits on a message being sent, to see whether it binds. */
export const BIND_WAIT = Duration.seconds(3);
/**
 * The longest that news for a thread waits for its turn to be done with a person's computer, counted
 * from the last message in the turn that the person's computer signed. Each new one starts it again,
 * as they just asked for something. Nothing the agent does moves it.
 */
export const DEVICE_NEWS_WAIT_MOST_MS = 20 * 60_000;
const DEVICE_CONNECTS_WITHIN_MS = 5_000;
const PAGE_LISTENS_WITHIN_MS = 1_000;
const THREADS_MOST = 1_000;
const MESSAGES_MOST = 200;

/** What a call wants of the device. An app goes by the turn's grant, on every device. */
export type Wants = "app" | "folder";

interface WrittenByPerson {
  readonly person: string;
  readonly sentAt: number;
  readonly typed: string;
  signed?: { readonly grant: SignedTurnGrant; readonly device: OnlineDevice } | undefined;
  none: NoDeviceTurn;
  offer?: string | undefined;
}

interface OpenTurn {
  readonly id: TurnId;
  readonly refused: Map<string, DeviceRefusal>;
  others?: Others | undefined;
  declinedToLend: boolean;
  offering?: Deferred.Deferred<void> | undefined;
  bound?: { -readonly [K in keyof DeviceTurn]: DeviceTurn[K] } | undefined;
  boundMessageTakenAt?: number;
  beforehand?: DeviceTurn | undefined;
  wroteLast?: { readonly person: string | undefined } | undefined;
  anywhere?: { -readonly [K in keyof DeviceTurn]: DeviceTurn[K] } | undefined;
}

interface Kept {
  readonly starts: Map<string, WrittenByPerson>;
  readonly joins: Map<string, WrittenByPerson>;
  open?: OpenTurn | undefined;
}

interface Page {
  readonly threadId: ThreadId;
  readonly person: string;
  readonly wanted: Deferred.Deferred<void>;
  readonly answer: Deferred.Deferred<DeviceOfferAnswer>;
  offeredFor?: WrittenByPerson | undefined;
}

const keepLatest = <V>(map: Map<string, V>, key: string, value: V, most: number) => {
  map.delete(key);
  map.set(key, value);
  for (const oldest of map.keys()) {
    if (map.size <= most) break;
    map.delete(oldest);
  }
};

const none = (why: NoDeviceTurnReason, how?: string): DeviceStanding => ({ none: { why, how } });

const oneLine = (text: string) =>
  text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}"]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

const signerOf = (
  devices: Pick<Devices, "list" | "ownedBy">,
  person: string,
  signed: SignedTurnGrant,
  expected: { readonly origin: string; readonly workspace: string; readonly thread: string },
  now: number,
): OnlineDevice | undefined => {
  for (const summary of devices.list(expected.workspace)) {
    if (summary.owner !== person) continue;
    const device = devices.ownedBy(person, expected.workspace, summary.deviceId);
    if (device !== undefined && turnGrantHolds(device.publicKey, signed, expected, now))
      return device;
  }
  return undefined;
};

/**
 * Binds a person's device grant to one turn, on a thread that person started (or a workspace's
 * orchestrator nobody started) and no other thread spawned, with a device of theirs dialled in for
 * the workspace the grant names: the front's name for this server.
 *
 * A turn may ask while it is the thread's open one, everything a person wrote in it is a message this
 * one wrote from a window of their own (`sending`, `steering`), and the latest of those carries a
 * grant in its time. So a message they write in the middle of a turn keeps it, or gives it, the
 * computer, whatever began the turn. A message that waited in the queue counts from when its turn
 * took it, if nobody edited it meanwhile and that was within `DEVICE_QUEUE_WAIT_MOST_MS` of when its
 * grant says it was written.
 *
 * Another person's message, answer to a card or change to what waits on the user ends that for good,
 * and so does text whose writer can't be told: no later message gives a turn either was in the
 * computer. A wake, a digest, a worker's report and text known to come from outside don't, as they
 * don't end a folder's permission (`othersWrote`): so any of them can steer what the turn asks for.
 *
 * The embedding host's automatic decision on an action (`DecisionHook`) isn't such input, though the
 * agent reads its reason: it is the rule of whoever runs the server, the same that is asked before
 * every request to a computer, and it only ever holds the agent back. A person who answers a card
 * the host asked for is a person answering a card.
 *
 * A turn with no such grant may still ask under a permission the person gave a folder beforehand,
 * whatever began it, where no other person ever wrote in the thread, as far as the server can tell
 * (`othersWrote`). Text from GitHub, a chat or an event is no person's who wrote there.
 * It is then sent as that (`DeviceRequestBy.standing`), to the one computer of theirs that is
 * dialled in and knows such requests, which goes by its own record of what they allowed.
 *
 * A computer whose hello says `anyThread` is asked in a folder by any thread that works for its
 * person, a worker's included, whatever began the turn and whoever wrote in the thread before: it
 * goes by what they allowed, or asks them. A thread works for the person who started it. In an
 * orchestrator nobody started that is who typed in the turn, or else last before it, and for a worker
 * it started, who had typed there last by then. One that runs from a profile works for nobody. Only another person who writes or answers in
 * the turn itself ends that. Apps go by the rules above there too.
 *
 * Where their latest message came with the app's word that it can be asked again
 * (`DeviceNoGrant.offer`), `wantDevice` has the page that sent it ask the app, once for that message.
 * The app decides what it shows the person, who alone lends. When they didn't, the turn offers no
 * more.
 */
export const makeDeviceTurns = (options: DeviceTurnsOptions) => {
  const now = options.now ?? Date.now;
  const recheckEvery = options.recheckEvery ?? Duration.seconds(1);
  const threads = new Map<string, Kept>();
  const binding = new Map<
    ThreadId,
    { readonly settled: Deferred.Deferred<void>; readonly signedAt: number | undefined }
  >();
  const pages = new Map<string, Page>();
  const leaders = new Map<string, { readonly person: string | undefined }>();

  const keptOf = (threadId: ThreadId): Kept => {
    const kept = threads.get(threadId) ?? { starts: new Map(), joins: new Map() };
    keepLatest(threads, threadId, kept, THREADS_MOST);
    return kept;
  };

  const starterOf = (threadId: ThreadId) =>
    options.store.getThread(threadId).pipe(
      Effect.map((thread) => thread.startedBy),
      Effect.orElseSucceed(() => undefined),
    );

  const threadProblem = (threadId: ThreadId, person: string | undefined) =>
    options.store.getThread(threadId).pipe(
      Effect.map((thread): NoDeviceTurn | undefined => {
        if (thread.spawnedBy !== undefined || thread.role === "dream") return { why: "worker" };
        const theirs =
          person === undefined ||
          thread.startedBy === person ||
          (thread.startedBy === undefined && thread.role === "orchestrator");
        return theirs ? undefined : { why: "not-their-thread" };
      }),
      Effect.orElseSucceed((): NoDeviceTurn => ({ why: "no-word" })),
    );

  const signedBy = (threadId: ThreadId, person: string, grant: SignedTurnGrant) => {
    const device = signerOf(
      options.devices,
      person,
      grant,
      { origin: options.origin, workspace: grant.grant.workspace, thread: threadId },
      now(),
    );
    return device === undefined ? undefined : { grant, device };
  };

  const written = (
    threadId: ThreadId,
    person: string,
    input: UserInput,
    grant: SignedTurnGrant | undefined,
    app: DeviceNoGrant | undefined,
  ): Effect.Effect<WrittenByPerson> =>
    Effect.gen(function* () {
      const problem = yield* threadProblem(threadId, person);
      const signed =
        grant === undefined || problem !== undefined
          ? undefined
          : signedBy(threadId, person, grant);
      const said = { person, sentAt: now(), typed: typedParts(input) };
      if (signed !== undefined) return { ...said, signed, none: { why: "grant-over" } };
      const how = app?.how === undefined ? "" : oneLine(app.how);
      const reason: NoDeviceTurn =
        problem ??
        (grant !== undefined
          ? { why: "not-connected" }
          : app === undefined
            ? { why: "no-word" }
            : { why: app.why, ...(how === "" ? {} : { how }) });
      if (grant !== undefined || app !== undefined)
        yield* Effect.logInfo(
          grant === undefined
            ? "devices: a message from the app has no grant"
            : "devices: a message's grant binds nothing",
        ).pipe(Effect.annotateLogs({ threadId, why: reason.why }));
      return { ...said, none: reason, offer: problem === undefined ? app?.offer : undefined };
    });

  const openTurn = (kept: Kept, id: TurnId): OpenTurn => {
    if (kept.open?.id !== id) kept.open = { id, refused: new Map(), declinedToLend: false };
    return kept.open;
  };

  interface Looked {
    readonly standing: DeviceStanding;
    readonly open?: OpenTurn;
    /** Everything a person wrote in the open turn is a message of its person's, known here. */
    readonly allTheirs?: boolean;
    /** Their latest message in the open turn, when that is so. */
    readonly latest?: WrittenByPerson;
    /** Who typed each typed message of the open turn, and answered a card in it. */
    readonly typed?: ReadonlyArray<string | undefined>;
    readonly answered?: ReadonlyArray<string | undefined>;
  }

  const personOf = (thread: Thread, open: OpenTurn, typed: ReadonlyArray<string | undefined>) =>
    Effect.gen(function* () {
      if (thread.role === "dream" || thread.profile !== undefined) return undefined;
      if (thread.spawnedBy !== undefined) {
        const known = leaders.get(thread.id);
        if (known !== undefined) return known.person;
        const person = yield* workedFor(options.store, thread, thread.spawnedBy.threadId);
        keepLatest(leaders, thread.id, { person }, THREADS_MOST);
        return person;
      }
      if (thread.startedBy !== undefined) return thread.startedBy;
      if (thread.role !== "orchestrator") return undefined;
      const inTurn = typed.find((each) => each !== undefined);
      if (inTurn !== undefined) return inTurn;
      open.wroteLast ??= { person: yield* lastTypedBy(options.store, thread.id) };
      return open.wroteLast.person;
    });

  const askedAnywhere = (
    threadId: ThreadId,
    { open, standing, typed = [], answered = [] }: Looked,
  ): Effect.Effect<DeviceStanding | undefined> =>
    Effect.gen(function* () {
      if (open === undefined) return undefined;
      const thread = yield* options.store.getThread(threadId).pipe(Effect.option);
      if (Option.isNone(thread)) return undefined;
      const person = yield* personOf(thread.value, open, typed);
      if (person === undefined) return undefined;
      const { bound } = open;
      const signed = standing.turn !== undefined && standing.turn === bound ? bound : undefined;
      const theirs = options.devices.anyThreadOf(person);
      const device =
        signed === undefined
          ? theirs.length === 1
            ? theirs[0]
            : undefined
          : theirs.find(
              ({ deviceId, workspace }) =>
                signed.person === person &&
                deviceId === signed.deviceId &&
                workspace === signed.workspace,
            );
      if (device === undefined) return undefined;
      const another = (each: string | undefined) => each !== undefined && each !== person;
      if (typed.some(another) || answered.some(another))
        return { none: { why: "other-input", typedOnly: true } };
      if (typed.includes(undefined) || answered.includes(undefined))
        return { none: { why: "untold", typedOnly: true } };
      const { deviceId, workspace } = device;
      const before = open.anywhere;
      const turn =
        before?.person === person && before.deviceId === deviceId && before.workspace === workspace
          ? before
          : {
              threadId,
              turnId: open.id,
              person,
              workspace,
              deviceId,
              anyThread: true as const,
              refused: open.refused,
            };
      open.anywhere = Object.assign(turn, {
        grant: signed?.grant,
        waitedMs: signed?.waitedMs,
        noGrant: standing.none,
      });
      return { turn: open.anywhere };
    });

  const askedBeforehand = (threadId: ThreadId, open: OpenTurn, noGrant: NoDeviceTurn) =>
    Effect.gen(function* () {
      const thread = yield* options.store.getThread(threadId).pipe(Effect.option);
      if (Option.isNone(thread)) return undefined;
      const { spawnedBy, role, startedBy } = thread.value;
      if (spawnedBy !== undefined || role === "dream") return undefined;
      const words = yield* options.store.threadWords(threadId);
      const [only, ...more] = words.writers;
      const person = startedBy ?? (role === "orchestrator" && more.length === 0 ? only : undefined);
      if (person === undefined || othersWrote(words, person)) return undefined;
      const [device, ...others] = options.devices.standingOf(person);
      if (device === undefined || others.length > 0) return undefined;
      const { deviceId, workspace } = device;
      const before = open.beforehand;
      if (
        before?.person !== person ||
        before.deviceId !== deviceId ||
        before.workspace !== workspace
      )
        open.beforehand = {
          threadId,
          turnId: open.id,
          person,
          workspace,
          deviceId,
          refused: open.refused,
          noGrant,
        };
      return open.beforehand;
    });

  const look = (threadId: ThreadId, wants: Wants): Effect.Effect<Looked> =>
    Effect.gen(function* () {
      const looked = yield* lookAtMessages(threadId);
      const { open, standing } = looked;
      const anywhere = wants === "folder" ? yield* askedAnywhere(threadId, looked) : undefined;
      if (anywhere !== undefined) return { ...looked, standing: anywhere };
      if (open === undefined || standing.turn !== undefined) return looked;
      const turn = yield* askedBeforehand(threadId, open, standing.none);
      return turn === undefined ? looked : { ...looked, standing: { turn } };
    });

  const lookAtMessages = (threadId: ThreadId): Effect.Effect<Looked> =>
    Effect.gen(function* () {
      const settling = binding.get(threadId);
      if (settling !== undefined)
        yield* Deferred.await(settling.settled).pipe(
          Effect.timeoutOption(BIND_WAIT),
          Effect.asVoid,
        );
      return yield* lookAtOpenTurn(threadId);
    });

  const lookAtOpenTurn = (threadId: ThreadId): Effect.Effect<Looked> =>
    Effect.gen(function* () {
      const kept = keptOf(threadId);
      const last = yield* options.store.lastTurn(threadId);
      if (last === undefined || last.endedAt !== undefined) return { standing: none("turn-over") };
      const open = openTurn(kept, last.id);
      const inputs = (yield* options.store.turnMessages(threadId, last.id)).filter(
        (message) => message.role === "user",
      );
      const own = inputs.filter(isTyped);
      const messages = own.map((message) => {
        const joined = kept.joins.get(message.id);
        if (joined === undefined)
          return message === inputs[0] ? kept.starts.get(last.id) : undefined;
        if (typedBy(message) !== joined.person) return undefined;
        if (!sameTyped(message, joined.typed)) {
          joined.signed = joined.offer = undefined;
          joined.none = { why: "edited" };
        }
        return joined;
      });
      const writers = own.map((message, index) => messages[index]?.person ?? typedBy(message));
      const person = writers.find((each) => each !== undefined);
      const answers = (yield* TurnAnswers).of(last.id);
      const said = { open, typed: writers, answered: [...answers] };
      const whose = person ?? (own.length === 0 ? yield* starterOf(threadId) : undefined);
      const people = [...writers, ...(whose === undefined ? [] : answers)];
      const brought =
        whose === undefined ? undefined : yield* othersIn(options.store, inputs, whose, threadId);
      const others = people.some((each) => each !== undefined && each !== whose)
        ? "another"
        : (brought ?? (people.includes(undefined) ? "untold" : undefined));
      if (others === "another" || open.others === undefined) open.others = others;
      const latest = messages.at(-1);
      const theirs =
        open.others === undefined &&
        latest !== undefined &&
        messages.every((each) => each !== undefined);
      const signed = theirs ? latest.signed : undefined;
      const takenAt = own.at(-1)?.metadata?.createdAt ?? 0;
      const waited = Math.max(0, takenAt - (latest?.sentAt ?? 0));
      const tooLong =
        signed !== undefined && takenAt - signed.grant.grant.issuedAt > DEVICE_QUEUE_WAIT_MOST_MS;
      if (theirs && signed !== undefined && !tooLong) {
        const { device, grant } = signed;
        const hello = options.devices.ownedBy(latest.person, device.workspace, device.deviceId);
        const counts = (hello ?? device).hello.waits === true ? waited : 0;
        if (now() < grant.grant.expiresAt + counts) {
          const { bound } = open;
          const same =
            bound?.person === latest.person &&
            bound.deviceId === device.deviceId &&
            bound.workspace === device.workspace;
          const turn = same
            ? bound
            : {
                threadId,
                turnId: last.id,
                person: latest.person,
                workspace: device.workspace,
                deviceId: device.deviceId,
                refused: open.refused,
              };
          open.bound = Object.assign(turn, { grant, waitedMs: counts });
          open.boundMessageTakenAt = takenAt;
          return { ...said, standing: { turn: open.bound }, latest, allTheirs: true };
        }
        const asIfCounted = now() < grant.grant.expiresAt + waited;
        latest.none = { why: asIfCounted ? "waited-old-app" : "grant-over" };
      }
      const problem = yield* threadProblem(threadId, person);
      if (problem !== undefined) return { ...said, standing: { none: problem } };
      if (open.others !== undefined)
        return {
          standing: {
            none: {
              why: open.others === "another" ? "other-input" : "untold",
              texts: yield* textsOfOthers(options.store, threadId, inputs, whose ?? ""),
            },
          },
          ...said,
        };
      if (own.length === 0) return { ...said, standing: none("nobody-wrote") };
      if (!theirs) return { ...said, standing: none("not-traced") };
      const standing: DeviceStanding = tooLong
        ? none("waited-too-long")
        : signed === undefined && open.declinedToLend
          ? none("declined", latest.none.how)
          : { none: latest.none };
      return { ...said, standing, latest, allTheirs: true };
    });

  const offerThroughPage = (threadId: ThreadId, open: OpenTurn, latest: WrittenByPerson) =>
    Effect.gen(function* () {
      const id = latest.offer;
      if (id === undefined) return;
      let page = pages.get(id);
      for (let waited = 0; page === undefined && waited < PAGE_LISTENS_WITHIN_MS; waited += 50) {
        yield* Effect.sleep(Duration.millis(50));
        page = pages.get(id);
      }
      latest.offer = undefined;
      if (page === undefined) return;
      page.offeredFor = latest;
      yield* Deferred.succeed(page.wanted, undefined);
      const moved = Effect.gen(function* () {
        for (;;) {
          yield* Effect.sleep(recheckEvery);
          if ((yield* look(threadId, "app")).latest !== latest) return undefined;
        }
      });
      const answer = yield* Effect.raceFirst(Deferred.await(page.answer), moved).pipe(
        Effect.timeoutOption(Duration.millis(DEVICE_ASK_WAIT_MS)),
        Effect.ensuring(Effect.sync(() => pages.delete(id))),
      );
      if (answer._tag === "None") open.declinedToLend = true;
      else if (answer.value !== undefined && "why" in answer.value) {
        if (answer.value.why === "declined") open.declinedToLend = true;
        else latest.none = { why: answer.value.why, how: latest.none.how };
      }
    });

  return {
    /**
     * Sends `person`'s message with the grant their device signed for it, or the app's word on why
     * there is none. A grant that doesn't hold (another person's device, another thread or
     * workspace, out of time, a worker's thread) binds nothing and the message is sent as any
     * other. One the thread queues is known by its id there, for the turn that takes it.
     */
    sending: <A extends SendResult, E, R>(
      threadId: ThreadId,
      person: string | undefined,
      input: UserInput,
      signed: SignedTurnGrant | undefined,
      send: Effect.Effect<A, E, R>,
      app?: DeviceNoGrant,
    ): Effect.Effect<A, E, R> =>
      Effect.gen(function* () {
        if (person === undefined) return yield* send;
        const message = yield* written(threadId, person, input, signed, app);
        const id = makeQueueItemId();
        const settled = Deferred.makeUnsafe<void>();
        const sending = { settled, signedAt: message.signed === undefined ? undefined : now() };
        binding.set(threadId, sending);
        const { joins, starts } = keptOf(threadId);
        keepLatest(joins, id, message, MESSAGES_MOST);
        return yield* send.pipe(
          Effect.provideService(QueuedAs, id),
          Effect.tap((sent) =>
            Effect.sync(() => {
              if (!sent.queued) joins.delete(id);
              if (!sent.queued && sent.turnId !== undefined)
                keepLatest(starts, sent.turnId, message, MESSAGES_MOST);
            }),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              if (binding.get(threadId) === sending) binding.delete(threadId);
            }).pipe(Effect.andThen(Deferred.succeed(settled, undefined))),
          ),
        );
      }),
    /**
     * Steers `person`'s message into the running turn, as `sending` sends one: `steer` gives it the
     * id it is known by there. One the thread kept on its queue instead counts in the turn that takes
     * it, as `sending`'s does; one that went nowhere counts for nothing.
     */
    steering: <E extends { readonly _tag: string }, R>(
      threadId: ThreadId,
      person: string | undefined,
      input: UserInput,
      signed: SignedTurnGrant | undefined,
      steer: (messageId?: QueueItemId) => Effect.Effect<void, E, R>,
      app?: DeviceNoGrant,
    ): Effect.Effect<void, E, R> =>
      Effect.gen(function* () {
        if (person === undefined) return yield* steer();
        const id = makeQueueItemId();
        const { joins } = keptOf(threadId);
        keepLatest(joins, id, yield* written(threadId, person, input, signed, app), MESSAGES_MOST);
        yield* steer(id).pipe(
          Effect.tapError((error) =>
            Effect.sync(() => {
              if (
                error._tag !== "SteerUnconfirmed" &&
                !("kept" in error && error.kept !== undefined)
              )
                joins.delete(id);
            }),
          ),
        );
      }),
    /**
     * The device turn `threadId` is in now, or why it is in none. A check while a message is being
     * sent waits to see whether it binds.
     */
    standing: (threadId: ThreadId, wants: Wants = "folder"): Effect.Effect<DeviceStanding> =>
      Effect.map(look(threadId, wants), ({ standing }) => standing),
    current: (threadId: ThreadId, wants: Wants = "folder"): Effect.Effect<DeviceTurn | undefined> =>
      Effect.map(look(threadId, wants), ({ standing }) => standing.turn),
    /**
     * The turn `threadId` is in, while it uses apps its person said yes to: also once the message's
     * ten minutes are over. It ends with the turn, or as something the person didn't write joins it.
     */
    usingApps: (threadId: ThreadId): Effect.Effect<DeviceTurn | undefined> =>
      Effect.map(look(threadId, "app"), ({ allTheirs, open }) =>
        allTheirs === true && open?.bound?.appTask !== undefined ? open.bound : undefined,
      ),
    /**
     * Whether news for `threadId` is to wait: its turn took a message its person's computer signed,
     * and may still ask that computer, or uses apps there. Not for a computer that takes requests of any
     * thread and lends no apps, whose turn news doesn't end. Until twenty minutes after the last such
     * message at most (`DEVICE_NEWS_WAIT_MOST_MS`), and while one is being sent, for as long as a check
     * would wait to see whether it binds. It only delays: what the news brings counts as ever once it comes. Worked out from the
     * turn each time, and it waits on nothing, so it can be asked under the thread's lock.
     */
    keepsNewsOut: (threadId: ThreadId): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        const { signedAt } = binding.get(threadId) ?? {};
        if (signedAt !== undefined && now() < signedAt + Duration.toMillis(BIND_WAIT)) return true;
        const { allTheirs, open, standing } = yield* lookAtOpenTurn(threadId);
        const { bound, boundMessageTakenAt: takenAt } = open ?? {};
        if (allTheirs !== true || bound === undefined || takenAt === undefined) return false;
        if (now() >= takenAt + DEVICE_NEWS_WAIT_MOST_MS) return false;
        if (bound.appTask !== undefined) return true;
        const { anyThread, apps = [] } =
          options.devices.ownedBy(bound.person, bound.workspace, bound.deviceId)?.hello ?? {};
        const newsEndsIt = anyThread !== true || apps.length > 0;
        return newsEndsIt && standing.turn === bound;
      }),
    /**
     * `standing`, once the person was offered to let this turn ask their computer, where their
     * latest message allows an offer. Calls made while one offer is out wait for the same one.
     */
    wantDevice: (threadId: ThreadId, wants: Wants = "folder"): Effect.Effect<DeviceStanding> =>
      Effect.gen(function* () {
        const { standing, open, latest } = yield* look(threadId, wants);
        if (standing.turn?.grant !== undefined || standing.turn?.anyThread === true)
          return standing;
        if (open === undefined || latest === undefined) return standing;
        if (open.offering !== undefined) yield* Deferred.await(open.offering);
        else {
          if (open.declinedToLend || latest.offer === undefined) return standing;
          const offering = Deferred.makeUnsafe<void>();
          open.offering = offering;
          yield* offerThroughPage(threadId, open, latest).pipe(
            Effect.ensuring(
              Effect.suspend(() => {
                open.offering = undefined;
                return Deferred.succeed(offering, undefined);
              }),
            ),
          );
        }
        return (yield* look(threadId, wants)).standing;
      }),
    /** Waits, for the page that sent a message, until its turn wants the computer or can't. */
    wanted: (
      threadId: ThreadId,
      person: string,
      offerId: string,
    ): Effect.Effect<{ readonly wanted: boolean }> =>
      Effect.suspend(() => {
        if (pages.has(offerId) || pages.size >= THREADS_MOST)
          return Effect.succeed({ wanted: false });
        const page: Page = {
          threadId,
          person,
          wanted: Deferred.makeUnsafe<void>(),
          answer: Deferred.makeUnsafe<DeviceOfferAnswer>(),
        };
        pages.set(offerId, page);
        const over = Effect.gen(function* () {
          let seen: OpenTurn | undefined;
          for (;;) {
            yield* Effect.sleep(recheckEvery);
            const { latest, open } = yield* look(threadId, "app");
            if (latest?.offer === offerId) seen = open;
            else if (seen !== undefined) return yield* Deferred.isDone(page.wanted);
          }
        });
        return Effect.raceFirst(Deferred.await(page.wanted).pipe(Effect.as(true)), over).pipe(
          Effect.timeoutOption(Duration.millis(DEVICE_GRANT_TTL_MS)),
          Effect.map((answer) => ({ wanted: answer._tag === "Some" && answer.value })),
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (!(exit._tag === "Success" && exit.value.wanted)) pages.delete(offerId);
            }),
          ),
        );
      }),
    /**
     * The app's answer to an offer, from the page `wanted` told. A grant binds only while the
     * message it was offered for is still the latest of a turn that is all its person's.
     */
    answered: (
      threadId: ThreadId,
      person: string,
      offerId: string,
      answer: DeviceOfferAnswer,
    ): Effect.Effect<{ readonly bound: boolean }> =>
      Effect.gen(function* () {
        const page = pages.get(offerId);
        if (
          page === undefined ||
          page.threadId !== threadId ||
          page.person !== person ||
          page.offeredFor === undefined
        )
          return { bound: false };
        const { latest } = yield* look(threadId, "app");
        if (!("deviceGrant" in answer) || latest === undefined || latest !== page.offeredFor) {
          yield* Deferred.succeed(page.answer, answer);
          return { bound: false };
        }
        const grant = answer.deviceGrant;
        let signed = signedBy(threadId, person, grant);
        for (
          let waited = 0;
          signed === undefined && waited < DEVICE_CONNECTS_WITHIN_MS;
          waited += 250
        ) {
          yield* Effect.sleep(Duration.millis(250));
          signed = signedBy(threadId, person, grant);
        }
        if (signed === undefined || pages.get(offerId) !== page) {
          yield* Deferred.succeed(page.answer, { why: "not-connected" });
          return { bound: false };
        }
        latest.signed = signed;
        yield* Deferred.succeed(page.answer, answer);
        return { bound: (yield* look(threadId, "app")).standing.turn?.grant !== undefined };
      }),
  };
};

export type DeviceTurns = ReturnType<typeof makeDeviceTurns>;

/**
 * The device turns of this server's threads; none where nobody signs in through a front, since
 * there are no lent devices then.
 */
export class LentDeviceTurns extends Context.Service<LentDeviceTurns, DeviceTurns | undefined>()(
  "@gram/server/LentDeviceTurns",
) {
  static readonly layer = Layer.effect(
    LentDeviceTurns,
    Effect.gen(function* () {
      const devices = yield* LentDevices;
      const origin = (yield* ServerConfig).frontedIdentity?.origin;
      if (devices === undefined || origin === undefined) return undefined;
      return makeDeviceTurns({ devices, origin, store: yield* ThreadStore });
    }),
  );
}

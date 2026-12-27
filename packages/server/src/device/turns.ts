import type {
  DeviceId,
  DeviceNoGrant,
  DeviceNoGrantReason,
  DeviceOfferAnswer,
  DeviceRefusalReason,
  GramUIMessage,
  QueueItemId,
  SendResult,
  SignedTurnGrant,
  ThreadId,
  TurnId,
} from "@gram/contracts";
import { DEVICE_ASK_WAIT_MS, DEVICE_GRANT_TTL_MS } from "@gram/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ServerConfig } from "../config.ts";
import { ThreadStore, type ThreadStoreShape } from "../persistence/thread-store.ts";
import { othersWrote } from "../persistence/thread-words.ts";
import { makeQueueItemId } from "../runtime/runtime-state.ts";
import { TurnAnswers } from "../runtime/turn-answers.ts";
import type { Devices, OnlineDevice } from "./devices.ts";
import { turnGrantHolds } from "./keys.ts";
import { LentDevices } from "./service.ts";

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
  /** Why it has no grant, where it has none. */
  readonly noGrant?: NoDeviceTurn | undefined;
  /** Requests the device refused for good in this turn, by what they asked. */
  readonly refused: Map<string, DeviceRefusal>;
  /** The apps open on the device for this turn (`appTask`). */
  appTask?: AppTask | undefined;
}

/**
 * Why a thread's open turn can't ask a computer:
 *
 * - `worker`, `not-their-thread`: no turn of this thread can, for the person who wrote.
 * - `other-input`: something the person didn't write is part of the turn.
 * - `no-word`: their message came without the desktop app's word, as from a browser or the queue.
 * - `grant-over`: ten minutes passed since their message.
 * - `declined`: they were offered to lend a folder in this turn, and didn't.
 * - `turn-over`: the thread has no open turn.
 * - the rest: what the app said when they sent the message (`DeviceNoGrantReason`).
 */
export type NoDeviceTurnReason =
  | DeviceNoGrantReason
  | "worker"
  | "not-their-thread"
  | "other-input"
  | "no-word"
  | "grant-over"
  | "declined"
  | "turn-over";

export interface NoDeviceTurn {
  readonly why: NoDeviceTurnReason;
  /** Where in their app the person changes it, as the app worded it. */
  readonly how?: string | undefined;
}

export type DeviceStanding =
  | { readonly turn: DeviceTurn; readonly none?: undefined }
  | { readonly turn?: undefined; readonly none: NoDeviceTurn };

export interface DeviceTurnsOptions {
  readonly devices: Pick<Devices, "list" | "ownedBy" | "standingOf">;
  /** The public origin the person signed in to, which a grant must name. */
  readonly origin: string;
  readonly store: Pick<
    ThreadStoreShape,
    "getThread" | "lastTurn" | "listTurns" | "threadWords" | "turnMessages"
  >;
  readonly now?: () => number;
  /** How often a wait checks that its turn may still ask; a second by default. */
  readonly recheckEvery?: Duration.Duration;
}

/** How long a check waits on a message being sent, to see whether it binds. */
export const BIND_WAIT = Duration.seconds(3);
const DEVICE_CONNECTS_WITHIN_MS = 5_000;
const PAGE_LISTENS_WITHIN_MS = 1_000;
const THREADS_MOST = 1_000;
const MESSAGES_MOST = 200;

interface WrittenByPerson {
  readonly person: string;
  signed?: { readonly grant: SignedTurnGrant; readonly device: OnlineDevice } | undefined;
  none: NoDeviceTurn;
  offer?: string | undefined;
}

interface OpenTurn {
  readonly id: TurnId;
  readonly refused: Map<string, DeviceRefusal>;
  hadOtherInput: boolean;
  declinedToLend: boolean;
  offering?: Deferred.Deferred<void> | undefined;
  bound?: { -readonly [K in keyof DeviceTurn]: DeviceTurn[K] } | undefined;
  beforehand?: DeviceTurn | undefined;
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

const typedBy = (message: GramUIMessage) =>
  message.metadata?.author === "user" ? message.metadata.sentBy : undefined;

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
 * A turn may ask while it is the thread's open one, every input it has taken is a message that
 * person wrote from a window of their own (`sending`, `steering`), and the latest of those carries
 * a grant in its time. So a message they write in the middle of their own turn keeps it, or gives
 * it, the computer. Another person's message, another thread's, a wake or a notice, or
 * someone else's answer to a card of the turn or change to what waits on the user, ends that for good, and no later message gives a turn it was in the computer.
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
 * Where their latest message came with the app's word that it can be asked again
 * (`DeviceNoGrant.offer`), `wantDevice` has the page that sent it ask the app, once for that message.
 * The app decides what it shows the person, who alone lends. When they didn't, the turn offers no
 * more.
 */
export const makeDeviceTurns = (options: DeviceTurnsOptions) => {
  const now = options.now ?? Date.now;
  const recheckEvery = options.recheckEvery ?? Duration.seconds(1);
  const threads = new Map<string, Kept>();
  const binding = new Map<ThreadId, Deferred.Deferred<void>>();
  const pages = new Map<string, Page>();

  const keptOf = (threadId: ThreadId): Kept => {
    const kept = threads.get(threadId) ?? { starts: new Map(), joins: new Map() };
    keepLatest(threads, threadId, kept, THREADS_MOST);
    return kept;
  };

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
    grant: SignedTurnGrant | undefined,
    app: DeviceNoGrant | undefined,
  ): Effect.Effect<WrittenByPerson> =>
    Effect.gen(function* () {
      const problem = yield* threadProblem(threadId, person);
      const signed =
        grant === undefined || problem !== undefined
          ? undefined
          : signedBy(threadId, person, grant);
      if (signed !== undefined) return { person, signed, none: { why: "grant-over" } };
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
      return { person, none: reason, offer: problem === undefined ? app?.offer : undefined };
    });

  const openTurn = (kept: Kept, id: TurnId): OpenTurn => {
    if (kept.open?.id !== id)
      kept.open = { id, refused: new Map(), hadOtherInput: false, declinedToLend: false };
    return kept.open;
  };

  interface Looked {
    readonly standing: DeviceStanding;
    readonly open?: OpenTurn;
    /** Every input the open turn has taken is a message of its person's. */
    readonly allTheirs?: boolean;
    /** Their latest message in the open turn, when every input is theirs. */
    readonly latest?: WrittenByPerson;
  }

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

  const look = (threadId: ThreadId): Effect.Effect<Looked> =>
    Effect.gen(function* () {
      const looked = yield* lookAtMessages(threadId);
      const { open, standing } = looked;
      if (open === undefined || standing.turn !== undefined) return looked;
      const turn = yield* askedBeforehand(threadId, open, standing.none);
      return turn === undefined ? looked : { ...looked, standing: { turn } };
    });

  const lookAtMessages = (threadId: ThreadId): Effect.Effect<Looked> =>
    Effect.gen(function* () {
      const settling = binding.get(threadId);
      if (settling !== undefined)
        yield* Deferred.await(settling).pipe(Effect.timeoutOption(BIND_WAIT), Effect.asVoid);
      const kept = keptOf(threadId);
      const last = yield* options.store.lastTurn(threadId);
      if (last === undefined || last.endedAt !== undefined) return { standing: none("turn-over") };
      const open = openTurn(kept, last.id);
      const inputs = (yield* options.store.turnMessages(threadId, last.id)).filter(
        (message) => message.role === "user",
      );
      const messages = inputs.map((message, index) => {
        const joined = kept.joins.get(message.id);
        if (joined !== undefined) return typedBy(message) === joined.person ? joined : undefined;
        return index === 0 ? kept.starts.get(last.id) : undefined;
      });
      const person =
        messages.find((message) => message !== undefined)?.person ??
        inputs.map(typedBy).find((each) => each !== undefined);
      const foreign = inputs.some(
        (message, index) => (messages[index]?.person ?? typedBy(message)) !== person,
      );
      const answers = (yield* TurnAnswers).of(last.id);
      const answeredByOthers = [...answers].some((each) => each !== person);
      if (foreign || answeredByOthers || (person === undefined && inputs.length > 0))
        open.hadOtherInput = true;
      const latest = messages.at(-1);
      const theirs =
        !open.hadOtherInput && latest !== undefined && messages.every((each) => each !== undefined);
      const signed = theirs ? latest.signed : undefined;
      if (theirs && signed !== undefined && now() < signed.grant.grant.expiresAt) {
        const { device, grant } = signed;
        const { bound } = open;
        if (
          bound?.person === latest.person &&
          bound.deviceId === device.deviceId &&
          bound.workspace === device.workspace
        ) {
          bound.grant = grant;
          return { standing: { turn: bound }, open, latest, allTheirs: true };
        }
        open.bound = {
          threadId,
          turnId: last.id,
          person: latest.person,
          workspace: device.workspace,
          deviceId: device.deviceId,
          grant,
          refused: open.refused,
        };
        return { standing: { turn: open.bound }, open, latest, allTheirs: true };
      }
      const problem = yield* threadProblem(threadId, person);
      if (problem !== undefined) return { standing: { none: problem }, open };
      if (open.hadOtherInput) return { standing: none("other-input"), open };
      if (!theirs) return { standing: none("no-word"), open };
      const standing: DeviceStanding =
        signed === undefined && open.declinedToLend
          ? none("declined", latest.none.how)
          : { none: signed === undefined ? latest.none : { why: "grant-over" } };
      return { standing, open, latest, allTheirs: true };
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
          if ((yield* look(threadId)).latest !== latest) return undefined;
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
     * other; so is one the thread queues.
     */
    sending: <A extends SendResult, E, R>(
      threadId: ThreadId,
      person: string | undefined,
      signed: SignedTurnGrant | undefined,
      send: Effect.Effect<A, E, R>,
      app?: DeviceNoGrant,
    ): Effect.Effect<A, E, R> =>
      Effect.gen(function* () {
        if (person === undefined) return yield* send;
        const message = yield* written(threadId, person, signed, app);
        const settled = Deferred.makeUnsafe<void>();
        binding.set(threadId, settled);
        return yield* send.pipe(
          Effect.tap((sent) =>
            Effect.sync(() => {
              if (!sent.queued && sent.turnId !== undefined)
                keepLatest(keptOf(threadId).starts, sent.turnId, message, MESSAGES_MOST);
            }),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              if (binding.get(threadId) === settled) binding.delete(threadId);
            }).pipe(Effect.andThen(Deferred.succeed(settled, undefined))),
          ),
        );
      }),
    /**
     * Steers `person`'s message into the running turn, as `sending` sends one: `steer` gives it the
     * id it is known by there. One that didn't reach the turn counts for nothing, so the same words
     * coming out of the queue later bind nothing.
     */
    steering: <E extends { readonly _tag: string }, R>(
      threadId: ThreadId,
      person: string | undefined,
      signed: SignedTurnGrant | undefined,
      steer: (messageId?: QueueItemId) => Effect.Effect<void, E, R>,
      app?: DeviceNoGrant,
    ): Effect.Effect<void, E, R> =>
      Effect.gen(function* () {
        if (person === undefined) return yield* steer();
        const id = makeQueueItemId();
        const { joins } = keptOf(threadId);
        keepLatest(joins, id, yield* written(threadId, person, signed, app), MESSAGES_MOST);
        yield* steer(id).pipe(
          Effect.tapError((error) =>
            Effect.sync(() => {
              if (error._tag !== "SteerUnconfirmed") joins.delete(id);
            }),
          ),
        );
      }),
    /**
     * The device turn `threadId` is in now, or why it is in none. A check while a message is being
     * sent waits to see whether it binds.
     */
    standing: (threadId: ThreadId): Effect.Effect<DeviceStanding> =>
      Effect.map(look(threadId), ({ standing }) => standing),
    current: (threadId: ThreadId): Effect.Effect<DeviceTurn | undefined> =>
      Effect.map(look(threadId), ({ standing }) => standing.turn),
    /**
     * The turn `threadId` is in, while it uses apps its person said yes to: also once the message's
     * ten minutes are over. It ends with the turn, or as something the person didn't write joins it.
     */
    usingApps: (threadId: ThreadId): Effect.Effect<DeviceTurn | undefined> =>
      Effect.map(look(threadId), ({ allTheirs, open }) =>
        allTheirs === true && open?.bound?.appTask !== undefined ? open.bound : undefined,
      ),
    /**
     * `standing`, once the person was offered to let this turn ask their computer, where their
     * latest message allows an offer. Calls made while one offer is out wait for the same one.
     */
    wantDevice: (threadId: ThreadId): Effect.Effect<DeviceStanding> =>
      Effect.gen(function* () {
        const { standing, open, latest } = yield* look(threadId);
        if (standing.turn?.grant !== undefined || open === undefined || latest === undefined)
          return standing;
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
        return (yield* look(threadId)).standing;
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
            const { latest, open } = yield* look(threadId);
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
        const { latest } = yield* look(threadId);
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
        return { bound: (yield* look(threadId)).standing.turn?.grant !== undefined };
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

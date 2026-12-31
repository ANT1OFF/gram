import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ThreadId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import { DETACHED_GRACE_MS } from "../host/dial.ts";
import { LocalHostProcess } from "../host/local-process.ts";
import { CutAtBootRecord } from "./cut-at-boot.ts";
import { ContinuationBudget } from "./continuation-budget.ts";
import { KeptAnswersRecord } from "./kept-cards.ts";
import { OutwardTurns } from "./outward-turns.ts";
import { defined } from "../defined.ts";
import type { HostSessionsConnection } from "../host/protocol.ts";
import type { CostSession } from "./cost-ledger.ts";
import type { KeepHooks, KeepSessions, KeptSession } from "./kept-session.ts";

export interface KeptSessionsShape {
  /** Whether this Gram's sessions outlive it: those on this machine, or on joined machines. */
  readonly on: boolean;
  /** Whether they are the ones on joined machines (`makeMachineKeptSessions`). */
  readonly onMachines?: boolean;
  /** The threads whose session the host still had from the Gram before this one. */
  readonly survivors: ReadonlySet<ThreadId>;
  /**
   * The survivor of `threadId` on `machine` (this machine's own host when absent), handed to the
   * first session that opens for it there, once.
   */
  readonly take: KeepSessions["take"];
  readonly hooks: KeepHooks;
  /** Leaves this Gram's sessions running in the host as it quits, for the next one. */
  readonly detach: () => void;
  /** Ends a survivor no thread here takes up any more (its thread is gone). */
  readonly discard: (threadId: ThreadId) => Effect.Effect<void>;
  /**
   * Gives up a survivor nothing took up, once its thread's session couldn't open: the thread's next
   * session is a new one.
   */
  readonly giveUp: (threadId: ThreadId) => Effect.Effect<void>;
  readonly trackBackground?: (
    threadId: ThreadId,
    read: () => KeptSession["background"],
  ) => KeptSession["background"];
  /** Where the count of a survivor's cost stood at the last event it confirmed. */
  readonly costAt: (threadId: ThreadId) => CostSession | undefined;
  /** Notes where it stands for a session kept here, recorded with the next event it confirms. */
  readonly noteCost: (threadId: ThreadId, cost: CostSession) => void;
  /** How many sessions the record holds now: those that go on if Gram quits. */
  readonly recorded: () => number;
}

const off: KeptSessionsShape = {
  on: false,
  survivors: new Set(),
  take: () => undefined,
  hooks: { record: () => {}, progress: () => {}, forget: () => {}, detaching: () => false },
  detach: () => {},
  discard: () => Effect.void,
  giveUp: () => Effect.void,
  costAt: () => undefined,
  noteCost: () => {},
  recorded: () => 0,
};

interface Record {
  readonly hostPid: number;
  readonly sessions: ReadonlyArray<KeptSession>;
}

interface LeftSession extends KeptSession {
  readonly leftAt?: number | undefined;
}

interface MachineRecord {
  readonly owner: string;
  readonly sessions: ReadonlyArray<LeftSession>;
}

/** How often a running Gram records how far it came, for the next one should it die. */
export const PROGRESS_SAVE_MS = 5_000;

const isKept = (v: unknown): v is KeptSession =>
  Predicate.isObject(v) &&
  typeof v["threadId"] === "string" &&
  typeof v["handle"] === "string" &&
  typeof v["confirmed"] === "number" &&
  typeof v["opened"] === "object" &&
  v["opened"] !== null;

/** The record in `file`, or none when it is missing or unreadable. */
export const readRecord = (file: string): Record | undefined => {
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!Predicate.isObject(value)) return undefined;
    const sessions = value["sessions"];
    if (typeof value["hostPid"] !== "number" || !Array.isArray(sessions)) return undefined;
    return { hostPid: value["hostPid"], sessions: sessions.filter(isKept) };
  } catch {
    return undefined;
  }
};

const writeRecord = (file: string, record: Record | MachineRecord) => {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, JSON.stringify(record), { mode: 0o600 });
  renameSync(temporary, file);
};

const recordedIn = (
  live: Map<ThreadId, KeptSession>,
  save: () => void,
  progressDue: () => boolean,
) => {
  const background = new Map<ThreadId, () => KeptSession["background"]>();
  const costs = new Map<ThreadId, CostSession>();
  for (const [threadId, { cost }] of live) if (cost !== undefined) costs.set(threadId, cost);
  return {
    trackBackground: (id: ThreadId, read: () => KeptSession["background"]) => {
      background.set(id, read);
      return live.get(id)?.background;
    },
    record: (kept: KeptSession) => {
      const same = live.get(kept.threadId);
      if (same?.handle !== kept.handle) {
        costs.delete(kept.threadId);
        background.delete(kept.threadId);
      } else if (same.confirmed === kept.confirmed) return;
      const cost = costs.get(kept.threadId);
      const work = background.get(kept.threadId)?.();
      live.set(kept.threadId, {
        ...kept,
        ...(work === undefined ? {} : { background: work }),
        ...(cost === undefined ? {} : { cost }),
      });
      save();
    },
    progress: (threadId: ThreadId, handle: string, handled: number) => {
      const kept = live.get(threadId);
      if (kept?.handle !== handle || (kept.handled ?? 0) >= handled) return;
      live.set(threadId, { ...kept, handled });
      if (progressDue()) save();
    },
    forget: (threadId: ThreadId, handle: string) => {
      if (live.get(threadId)?.handle !== handle) return;
      live.delete(threadId);
      costs.delete(threadId);
      background.delete(threadId);
      save();
    },
    costAt: (threadId: ThreadId) => live.get(threadId)?.cost,
    noteCost: (threadId: ThreadId, { base, session }: CostSession) => {
      const kept = live.get(threadId);
      if (kept === undefined) return;
      costs.set(threadId, { base, session });
      if (kept.cost !== undefined) return;
      live.set(threadId, { ...kept, cost: { base, session } });
      save();
    },
  };
};

/**
 * The kept sessions of a host kept running after Gram quits, recorded in `file`: those it still
 * has from the last Gram are checked against it now, and every session from here on is recorded.
 */
export const makeKeptSessions = (
  file: string,
  sessions: HostSessionsConnection,
  hostPid: number,
): Effect.Effect<KeptSessionsShape> =>
  Effect.gen(function* () {
    const before = readRecord(file);
    const live = new Map<ThreadId, KeptSession>();
    if (before !== undefined && before.hostPid === hostPid) {
      for (const kept of before.sessions) {
        const there = yield* sessions.processId(kept.handle).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        if (there) live.set(kept.threadId, kept);
      }
    }
    const survivors = new Set(live.keys());
    const untaken = new Map(live);
    let detaching = false;
    let progressSaveAt = 0;
    const save = () => {
      try {
        writeRecord(file, { hostPid, sessions: [...live.values()] });
      } catch (_unwritableAGramOpenedAfterThisOneFindsNothing) {}
    };
    save();
    const { record, progress, forget, costAt, noteCost, trackBackground } = recordedIn(
      live,
      save,
      () => {
        const now = performance.now();
        if (!detaching && now < progressSaveAt) return false;
        progressSaveAt = now + PROGRESS_SAVE_MS;
        return true;
      },
    );
    const discard = (threadId: ThreadId) =>
      Effect.suspend(() => {
        const kept = live.get(threadId);
        untaken.delete(threadId);
        if (kept === undefined) return Effect.void;
        live.delete(threadId);
        save();
        return sessions.close(kept.handle);
      });
    return {
      on: true,
      survivors,
      take: (threadId) => {
        const kept = untaken.get(threadId);
        untaken.delete(threadId);
        return kept;
      },
      hooks: { record, progress, forget, detaching: () => detaching },
      detach: () => {
        detaching = true;
        save();
      },
      discard,
      giveUp: (threadId) =>
        Effect.suspend(() => (untaken.has(threadId) ? discard(threadId) : Effect.void)),
      costAt,
      trackBackground,
      noteCost,
      recorded: () => live.size,
    } satisfies KeptSessionsShape;
  });

/** Where a Gram's state is kept when not on its own disk, so that a Gram that dies leaves it whole. */
export interface KeptSessionsStore {
  /** When the Gram before this one was last heard of; absent when it stopped in order. */
  readonly diedAt?: number;
  /** Waits until the record as it is now is kept. */
  readonly settled: Effect.Effect<void>;
}

const readOwner = (file: string): string | undefined => {
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Predicate.isObject(value) && typeof value["owner"] === "string"
      ? value["owner"]
      : undefined;
  } catch {
    return undefined;
  }
};

const readLeftSessions = (file: string): ReadonlyArray<LeftSession> => {
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!Predicate.isObject(value) || !Array.isArray(value["sessions"])) return [];
    return value["sessions"].filter(isKept).filter((kept) => kept.machine !== undefined);
  } catch {
    return [];
  }
};

/**
 * The kept sessions of a Gram whose agents run on joined machines, recorded in `file`. A machine's
 * host keeps its sessions for `DETACHED_GRACE_MS` without a connection, so a Gram that stops in
 * order leaves them running, and one that starts within that time takes them up as their machines
 * dial in. Which of them are still there is only known then: a session its machine no longer has,
 * or whose machine doesn't come back, ends as it does after any dropped connection.
 *
 * Without a store of its state, only a Gram that stopped in order leaves survivors: a running one's
 * record says of none when it was left, so a Gram that dies leaves none. With one (`store`), every
 * session of a Gram that died is a survivor, left when that Gram was last heard of. A session whose machine hasn't dialled in when this
 * Gram stops too keeps the time it was first left, so restarts don't put off its end.
 * A session discarded here is left to its machine's host, which ends one nobody follows.
 *
 * A Gram that another one started over the same `file` has replaced while it still ran leaves the
 * record to that one, which took none of its sessions up, and ends them itself as it stops.
 */
export const makeMachineKeptSessions = (
  file: string,
  store?: KeptSessionsStore,
): Effect.Effect<KeptSessionsShape> =>
  Effect.gen(function* () {
    const clock = yield* Clock.Clock;
    const now = clock.currentTimeMillisUnsafe();
    const leftAt = new Map<ThreadId, number>();
    const live = new Map<ThreadId, KeptSession>();
    for (const { leftAt: recorded, ...kept } of readLeftSessions(file)) {
      const at = recorded ?? store?.diedAt;
      if (typeof at !== "number" || now < at || now - at >= DETACHED_GRACE_MS) continue;
      live.set(kept.threadId, kept);
      leftAt.set(kept.threadId, at);
    }
    const survivors = new Set(live.keys());
    const untaken = new Map(live);
    const owner = randomUUID();
    const write = (sessions: ReadonlyArray<LeftSession>) => {
      try {
        writeRecord(file, { owner, sessions });
      } catch (_unwritableTheNextGramFindsNothing) {}
    };
    const replaced = () => {
      const last = readOwner(file);
      return last !== undefined && last !== owner;
    };
    let detachedAt: number | undefined;
    const save = () => {
      if (replaced()) return;
      const at = detachedAt;
      const all = [...live.values()];
      write(
        at === undefined
          ? running(all)
          : all.map((k) => ({ ...k, leftAt: leftAt.get(k.threadId) ?? at })),
      );
    };
    const running = (all: ReadonlyArray<KeptSession>): ReadonlyArray<LeftSession> =>
      store === undefined ? all : all.map((k) => defined({ ...k, leftAt: leftAt.get(k.threadId) }));
    write(running([...live.values()]));
    let progressSaveAt = 0;
    const { record, progress, forget, costAt, noteCost, trackBackground } = recordedIn(
      live,
      save,
      () => {
        if (detachedAt !== undefined) return true;
        const at = performance.now();
        if (store === undefined || at < progressSaveAt) return false;
        progressSaveAt = at + PROGRESS_SAVE_MS;
        return true;
      },
    );
    const discard = (threadId: ThreadId) =>
      Effect.sync(() => {
        untaken.delete(threadId);
        if (live.delete(threadId)) save();
      });
    return {
      on: true,
      onMachines: true,
      survivors,
      take: (threadId, machine) => {
        const kept = untaken.get(threadId);
        untaken.delete(threadId);
        return kept?.machine === machine ? kept : undefined;
      },
      hooks: {
        record: (kept) => {
          leftAt.delete(kept.threadId);
          record(kept);
        },
        progress,
        forget,
        detaching: () => detachedAt !== undefined,
        ...(store === undefined ? {} : { saved: store.settled }),
      },
      detach: () => {
        if (detachedAt !== undefined || replaced()) return;
        detachedAt = clock.currentTimeMillisUnsafe();
        save();
      },
      discard,
      giveUp: (threadId) =>
        Effect.suspend(() => (untaken.has(threadId) ? discard(threadId) : Effect.void)),
      costAt,
      trackBackground,
      noteCost,
      recorded: () => (replaced() ? 0 : live.size),
    } satisfies KeptSessionsShape;
  });

/**
 * The turns a boot closed (`CutAtBootRecord`), the answers to cards that outlived one
 * (`KeptAnswersRecord`), the continuation budget (`ContinuationBudget`) and what each open turn did outwardly (`OutwardTurns`), kept in `dataDir` whenever the database is a
 * file; for an in-memory database, whose threads don't outlive the run either, nothing recorded and
 * a budget for this run.
 */
export const bootRecords = (
  dataDir: string,
  databaseFile: string,
  store?: KeptSessionsStore,
): Layer.Layer<CutAtBootRecord | ContinuationBudget | OutwardTurns | KeptAnswersRecord> =>
  databaseFile === ":memory:"
    ? Layer.mergeAll(
        Layer.succeed(CutAtBootRecord, CutAtBootRecord.off),
        Layer.sync(ContinuationBudget, ContinuationBudget.inMemory),
        Layer.sync(OutwardTurns, OutwardTurns.off),
        Layer.sync(KeptAnswersRecord, KeptAnswersRecord.inMemory),
      )
    : Layer.mergeAll(
        CutAtBootRecord.layer(dataDir),
        ContinuationBudget.layer(dataDir),
        OutwardTurns.layer(dataDir),
        KeptAnswersRecord.layer(dataDir, store?.settled),
      );

export class KeptSessions extends Context.Service<KeptSessions, KeptSessionsShape>()(
  "@gram/server/KeptSessions",
) {
  /** Nothing kept: this machine's host ends with Gram, as it always did. */
  static readonly off: KeptSessionsShape = off;

  /**
   * What one boot leaves for the next in `dataDir`: the kept sessions (`layer`), only where Gram
   * keeps terminals (`keptTerminals`, absent when headless or in memory), and the turns a boot
   * closed (`CutAtBootRecord`) and the continuation budget (`ContinuationBudget`), whenever the
   * database is a file: a headless Gram restarted by its supervisor keeps them too. A `headless`
   * Gram, whose agents all run on joined machines, keeps the sessions there instead
   * (`makeMachineKeptSessions`).
   */
  static acrossBoots(
    dataDir: string,
    keptTerminals: string | undefined,
    databaseFile: string,
    headless = false,
    store?: KeptSessionsStore,
  ): Layer.Layer<
    KeptSessions | CutAtBootRecord | ContinuationBudget | OutwardTurns | KeptAnswersRecord,
    never,
    LocalHostProcess
  > {
    return Layer.merge(
      keptTerminals !== undefined
        ? KeptSessions.layer(dataDir)
        : headless && databaseFile !== ":memory:"
          ? Layer.effect(
              KeptSessions,
              makeMachineKeptSessions(join(dataDir, "remote-access", "sessions.json"), store),
            )
          : Layer.succeed(KeptSessions, off),
      bootRecords(dataDir, databaseFile, store),
    );
  }

  /**
   * The kept sessions of this machine's host when it is the one kept running after Gram quits
   * (`LocalHostProcess.keptRunning`), recorded in Gram's data folder; nothing kept otherwise.
   */
  static layer(dataDir: string): Layer.Layer<KeptSessions, never, LocalHostProcess> {
    return Layer.effect(
      KeptSessions,
      Effect.gen(function* () {
        const local = yield* LocalHostProcess;
        const connection = local.connection;
        if (connection === undefined || local.keptRunning !== true) return off;
        return yield* makeKeptSessions(
          join(dataDir, "local-host", "sessions.json"),
          connection.sessions,
          connection.hello.pid,
        );
      }),
    );
  }
}

/** Removes the record, for a Gram whose host is no longer kept running. */
export const forgetKeptSessions = (dataDir: string) =>
  rmSync(join(dataDir, "local-host", "sessions.json"), { force: true });

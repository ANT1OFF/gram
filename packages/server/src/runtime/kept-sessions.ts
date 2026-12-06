import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ThreadId } from "@gram/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import { LocalHostProcess } from "../host/local-process.ts";
import { CutAtBootRecord } from "./cut-at-boot.ts";
import { ContinuationBudget } from "./continuation-budget.ts";
import { OutwardTurns } from "./outward-turns.ts";
import type { HostSessionsConnection } from "../host/protocol.ts";
import type { KeepHooks, KeptSession } from "./host-agent-sessions.ts";

export interface KeptSessionsShape {
  /** Whether this Gram's sessions on this machine outlive it: its host is kept running. */
  readonly on: boolean;
  /** The threads whose session the host still had from the Gram before this one. */
  readonly survivors: ReadonlySet<ThreadId>;
  /** The survivor of `threadId`, handed to the first session that opens for it, once. */
  readonly take: (threadId: ThreadId) => KeptSession | undefined;
  readonly hooks: KeepHooks;
  /** Leaves this Gram's sessions running in the host as it quits, for the next one. */
  readonly detach: () => void;
  /** Ends a survivor no thread here takes up any more (its thread is gone). */
  readonly discard: (threadId: ThreadId) => Effect.Effect<void>;
  /** How many sessions the record holds now: those that go on if Gram quits. */
  readonly recorded: () => number;
}

const off: KeptSessionsShape = {
  on: false,
  survivors: new Set(),
  take: () => undefined,
  hooks: { record: () => {}, forget: () => {}, detaching: () => false },
  detach: () => {},
  discard: () => Effect.void,
  recorded: () => 0,
};

interface Record {
  readonly hostPid: number;
  readonly sessions: ReadonlyArray<KeptSession>;
}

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

const writeRecord = (file: string, record: Record) => {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, JSON.stringify(record), { mode: 0o600 });
  renameSync(temporary, file);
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
    const save = () => {
      try {
        writeRecord(file, { hostPid, sessions: [...live.values()] });
      } catch (_unwritableAGramOpenedAfterThisOneFindsNothing) {}
    };
    save();
    return {
      on: true,
      survivors,
      take: (threadId) => {
        const kept = untaken.get(threadId);
        untaken.delete(threadId);
        return kept;
      },
      hooks: {
        record: (kept) => {
          const same = live.get(kept.threadId);
          if (
            same !== undefined &&
            same.handle === kept.handle &&
            same.confirmed === kept.confirmed
          )
            return;
          live.set(kept.threadId, kept);
          save();
        },
        forget: (threadId, handle) => {
          if (live.get(threadId)?.handle !== handle) return;
          live.delete(threadId);
          save();
        },
        detaching: () => detaching,
      },
      detach: () => {
        detaching = true;
        save();
      },
      discard: (threadId) =>
        Effect.suspend(() => {
          const kept = live.get(threadId);
          untaken.delete(threadId);
          if (kept === undefined) return Effect.void;
          live.delete(threadId);
          save();
          return sessions.close(kept.handle);
        }),
      recorded: () => live.size,
    } satisfies KeptSessionsShape;
  });

/**
 * The turns a boot closed (`CutAtBootRecord`), the continuation budget (`ContinuationBudget`) and
 * what each open turn did outwardly (`OutwardTurns`), kept in `dataDir` whenever the database is a
 * file; for an in-memory database, whose threads don't outlive the run either, nothing recorded and
 * a budget for this run.
 */
export const bootRecords = (
  dataDir: string,
  databaseFile: string,
): Layer.Layer<CutAtBootRecord | ContinuationBudget | OutwardTurns> =>
  databaseFile === ":memory:"
    ? Layer.mergeAll(
        Layer.succeed(CutAtBootRecord, CutAtBootRecord.off),
        Layer.sync(ContinuationBudget, ContinuationBudget.inMemory),
        Layer.sync(OutwardTurns, OutwardTurns.off),
      )
    : Layer.mergeAll(
        CutAtBootRecord.layer(dataDir),
        ContinuationBudget.layer(dataDir),
        OutwardTurns.layer(dataDir),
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
   * database is a file: a headless Gram restarted by its supervisor keeps them too.
   */
  static acrossBoots(
    dataDir: string,
    keptTerminals: string | undefined,
    databaseFile: string,
  ): Layer.Layer<
    KeptSessions | CutAtBootRecord | ContinuationBudget | OutwardTurns,
    never,
    LocalHostProcess
  > {
    return Layer.merge(
      keptTerminals === undefined ? Layer.succeed(KeptSessions, off) : KeptSessions.layer(dataDir),
      bootRecords(dataDir, databaseFile),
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

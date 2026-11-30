import {
  effectiveCheckout,
  fieldsOf,
  HostId,
  hostOf,
  type Thread,
  type ThreadId,
  type ThreadWake,
  type WorkerLedgerEntry,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import { ServerConfig } from "../config.ts";
import { RemoteHosts, type RemoteHostsShape } from "../host/remote-hosts.ts";
import { privateJsonFile } from "../http/remote-sessions.ts";
import { Orchestration } from "../orchestration/service.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadPorts } from "../ports/service.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { DAY_MS } from "../zone-time.ts";
import {
  addSample,
  classifyMachine,
  closeWake,
  type IdleSpan,
  type IdleThreadFacts,
  isWakeTurn,
  KEEP_MS,
  limitOnWake,
  lookAtWake,
  type MachineKind,
  type OpenWake,
  pruneSpans,
  resumeSegments,
  type ResumeTiming,
  SAMPLE_EVERY_MS,
  summarize,
  wakeEnd,
} from "./idle-measure.ts";
import { releasableWorkers } from "./worker-machine-release.ts";
import { OnDemand } from "./on-demand.ts";
import { openPause, type PauseRecord, summarizePauses } from "./idle-pause.ts";
import {
  type CandidateThread,
  makeIdlePauser,
  type PauseCandidate,
  pauseCandidateOf,
} from "./idle-pause-live.ts";
import { hostServes } from "@gram/contracts/host";
import * as FiberMap from "effect/FiberMap";

const FILE = "idle-measure.json";
const FILE_MOST = 8 * 1024 * 1024;
const SPANS_MOST = 20_000;
const WAKES_MOST = 5_000;
const PAUSES_MOST = 5_000;
const LOOK_EVERY = "1 second";
const SUMMARY_EVERY = "1 hour";
const WEEK_MS = 7 * DAY_MS;
const ASK_BACK_MS = 10 * 60_000;

interface Kept {
  spans: ReadonlyArray<IdleSpan>;
  wakes: ReadonlyArray<ResumeTiming>;
  pauses: ReadonlyArray<PauseRecord>;
}

const keptMeasurements = (dataDir: string | undefined) => {
  const file = dataDir === undefined ? undefined : privateJsonFile(dataDir, FILE, FILE_MOST);
  let kept: Kept = { spans: [], wakes: [], pauses: [] };
  try {
    const read = fieldsOf(file?.read());
    const spans = read.get("spans");
    const wakes = read.get("wakes");
    const pauses = read.get("pauses");
    if (read.get("version") === 1 && Array.isArray(spans) && Array.isArray(wakes))
      kept = {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the measurements file is the one this module writes and keeps private
        spans: spans as IdleSpan[],
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as above
        wakes: wakes as ResumeTiming[],
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as above
        pauses: Array.isArray(pauses) ? (pauses as PauseRecord[]) : [],
      };
  } catch {
    kept = { spans: [], wakes: [], pauses: [] };
  }
  return {
    get: () => kept,
    set: (next: Kept, now: number) => {
      kept = {
        spans: pruneSpans(next.spans, now - KEEP_MS).slice(-SPANS_MOST),
        wakes: next.wakes.filter((wake) => wake.wakeAt >= now - KEEP_MS).slice(-WAKES_MOST),
        pauses: next.pauses.filter((pause) => pause.askedAt >= now - KEEP_MS).slice(-PAUSES_MOST),
      };
      return Effect.try(() => file?.write({ version: 1, ...kept })).pipe(
        Effect.catch((error) =>
          Effect.logWarning("idle machine measurements could not be kept").pipe(
            Effect.annotateLogs({ reason: String(error) }),
          ),
        ),
      );
    },
  };
};

const quietly = (what: string) =>
  Effect.catchCause((cause) => Effect.logWarning(`the idle machine ${what} failed`, cause));

type Machine = ReturnType<RemoteHostsShape["list"]>[number];

const onDemandWorkerKind = (machine: Machine): MachineKind | undefined =>
  machine.onDemand !== "worker"
    ? undefined
    : machine.via !== undefined
      ? "relayed"
      : machine.owner !== undefined
        ? "hosted"
        : undefined;

const facts = (
  thread: Thread,
  summary: NonNullable<Effect.Success<ReturnType<ThreadRuntimes["Service"]["summaryOf"]>>>,
  entry: WorkerLedgerEntry | undefined,
  plainWakes: ReadonlyArray<ThreadWake>,
  terminalBusy: boolean | undefined,
): IdleThreadFacts => {
  const atRest = summary.status !== "running" && summary.status !== "starting";
  const wakes = entry === undefined ? plainWakes : (entry.wakes ?? []);
  const prs = [
    ...(thread.boundPr === undefined ? [] : [thread.boundPr]),
    ...(thread.extraPrs ?? []),
  ];
  return {
    status: summary.status,
    compacting: summary.compaction !== undefined,
    subagents: atRest && summary.activity !== undefined,
    queued: summary.queue.length,
    pendingRequests: summary.pendingRequests.length,
    background: summary.background?.length ?? 0,
    terminalBusy,
    wakes: wakes.map((wake) => ({
      at: wake.at,
      ...(wake.onPr === undefined ? {} : { onPr: wake.onPr }),
      ...(wake.condition === undefined ? {} : { condition: wake.condition.kind }),
    })),
    runWatches: thread.runWatches?.length ?? 0,
    prMonitored:
      entry?.pr?.monitored === true ||
      (entry?.morePrs ?? []).some((pr) => pr.monitored === true) ||
      prs.some((pr) => pr.monitor || pr.reviewMonitor === true),
    limitWait: thread.limitWait !== undefined && thread.limitWait.cancelled !== true,
    reportStands: entry?.reportStands === true,
    reported: entry?.lastReport !== undefined,
    worker: thread.spawnedBy !== undefined,
    saveFailed: thread.savedWork?.lastFailure !== undefined,
  };
};

/**
 * Measures worker machines started on demand, observe only (`idle-measure.ts`): once a minute
 * whether each could have been away and what held it, and each cold wake's timeline from the
 * session that wanted it to the first turn on it. Kept in `remote-access/idle-measure.json` for
 * two weeks; an hourly log line `idle machine measurement` says what the last week and hour came
 * to, and each wake's timeline is logged as `machine resume timing`. At each sample a machine
 * that has been idle long enough is asked paused at its provider (`idle-pause.ts`), and each
 * pause is followed to its wake. With no such machines it does nothing; it never starts or holds
 * anything.
 */
export const IdleMeasureLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const remote = Option.getOrUndefined(yield* Effect.serviceOption(RemoteHosts));
    if (remote === undefined) return;
    const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig));
    const ports = Option.getOrUndefined(yield* Effect.serviceOption(ThreadPorts));
    const hosts = Option.getOrUndefined(yield* Effect.serviceOption(OnDemand));
    const orchestration = yield* Orchestration;
    const store = yield* ThreadStore;
    const runtimes = yield* ThreadRuntimes;
    const kept = keptMeasurements(
      config === undefined || config.databaseFile === ":memory:" ? undefined : config.dataDir,
    );
    const queuedAt = new Map<string, number>();
    const queuedSince = (item: string, now: number) => {
      const at = queuedAt.get(item) ?? now;
      queuedAt.set(item, at);
      return at;
    };
    const hostPausesOn = (id: string) =>
      remote.connection(HostId.make(id)).pipe(
        Effect.map((connection) => hostServes(connection.hello, "stop-detached")),
        Effect.orElseSucceed(() => false),
      );
    const askedBack = yield* FiberMap.make<HostId>();
    const backWithin = (id: HostId, until: number): Effect.Effect<void> =>
      Effect.gen(function* () {
        while (Date.now() < until) {
          const back = yield* remote.connection(id).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
          if (back) return;
          yield* Effect.sleep("1 second");
        }
      });
    const pauser = makeIdlePauser({
      hosts,
      remote,
      store: {
        get: () => kept.get().pauses,
        set: (pauses) => kept.set({ ...kept.get(), pauses }, Date.now()),
      },
      askBack: (id, owing) =>
        Effect.logInfo("a paused worker machine is asked back for work owed it").pipe(
          Effect.annotateLogs({ hostId: id, threads: owing.join(",") }),
          Effect.andThen(
            FiberMap.run(
              askedBack,
              id,
              remote.stops.wanting(id, backWithin(id, Date.now() + ASK_BACK_MS)),
              {
                onlyIfMissing: true,
              },
            ),
          ),
          Effect.asVoid,
        ),
    });
    const measured = () =>
      remote.list().flatMap((machine) => {
        const kind = onDemandWorkerKind(machine);
        return kind === undefined ? [] : [{ machine, kind }];
      });

    const sample = Effect.gen(function* () {
      const machines = measured();
      if (machines.length === 0) return;
      const now = Date.now();
      const online = new Set(
        machines.flatMap(({ machine }) => (machine.onlineSince === undefined ? [] : [machine.id])),
      );
      const followed = new Set(
        machines.flatMap(({ machine }) =>
          online.has(machine.id) ||
          openPause(kept.get().pauses, machine.name)?.pausedAt !== undefined
            ? [machine.id]
            : [],
        ),
      );
      const threads = (yield* store.listThreads).filter(
        (thread) => !(thread.spawnedBy === undefined && thread.parked === true),
      );
      const entries = new Map<ThreadId, WorkerLedgerEntry>();
      const finished = new Set<ThreadId>();
      const workspaces = new Set(
        threads.flatMap((thread) =>
          thread.workspaceId !== undefined && followed.has(hostOf(effectiveCheckout(thread)))
            ? [thread.workspaceId]
            : [],
        ),
      );
      for (const workspace of workspaces) {
        const ledger = yield* orchestration.ledger(workspace).pipe(Effect.option);
        if (Option.isNone(ledger)) continue;
        for (const id of releasableWorkers(ledger.value.features)) finished.add(id);
        for (const feature of ledger.value.features)
          for (const worker of feature.workers) entries.set(worker.threadId, worker);
      }
      const plainWakes = yield* store.listThreadWakes;
      let spans = kept.get().spans;
      const candidates: PauseCandidate[] = [];
      const seenQueued = new Set<string>();
      for (const { machine, kind } of machines) {
        const up = online.has(machine.id);
        const atWork = threads.filter(
          (thread) => hostOf(effectiveCheckout(thread)) === machine.id && !finished.has(thread.id),
        );
        const each: IdleThreadFacts[] = [];
        const read: CandidateThread[] = [];
        for (const thread of followed.has(machine.id) ? atWork : []) {
          const summary = yield* runtimes.summaryOf(thread.id);
          if (summary === undefined) continue;
          const terminalBusy =
            !up || ports === undefined ? undefined : yield* ports.terminalBusyNow(thread.id);
          const fact = facts(
            thread,
            summary,
            entries.get(thread.id),
            plainWakes.filter((wake) => wake.threadId === thread.id),
            terminalBusy,
          );
          read.push({
            thread,
            wakesAt: fact.wakes.flatMap((wake) => (wake.at === undefined ? [] : [wake.at])),
            queued: summary.queue.map((item) => item.id),
          });
          if (up) each.push(fact);
        }
        spans = addSample(spans, { name: machine.name, kind }, classifyMachine(up, each), now);
        for (const item of read.flatMap((thread) => thread.queued)) seenQueued.add(item);
        candidates.push(
          pauseCandidateOf(
            machine,
            kind,
            up && (yield* hostPausesOn(machine.id)),
            spans.findLast((span) => span.machine === machine.name),
            followed.has(machine.id)
              ? read
              : atWork.map((thread) => ({ thread, wakesAt: [], queued: [] })),
            (item) => queuedSince(item, now),
            now,
          ),
        );
      }
      for (const item of queuedAt.keys()) if (!seenQueued.has(item)) queuedAt.delete(item);
      yield* kept.set({ ...kept.get(), spans }, now);
      yield* pauser.consider(candidates);
    });

    const open = new Map<string, OpenWake>();
    const record = (machineId: string, timing: ResumeTiming) =>
      Effect.gen(function* () {
        yield* kept.set({ ...kept.get(), wakes: [...kept.get().wakes, timing] }, Date.now());
        yield* pauser.woke(machineId, timing);
        yield* Effect.logInfo("machine resume timing").pipe(
          Effect.annotateLogs({
            machine: timing.machine,
            kind: timing.kind,
            outcome: timing.outcome,
            wakeAt: new Date(timing.wakeAt).toISOString(),
            ...resumeSegments(timing),
          }),
        );
      });
    const workWaitingOn = (threads: ReadonlyArray<Thread>, machine: Machine) =>
      Effect.gen(function* () {
        const sessionsWaitingWhileAway =
          machine.onlineSince === undefined ? remote.stops.awaited(HostId.make(machine.id)) : [];
        const waiting = new Set<string>(sessionsWaitingWhileAway);
        for (const thread of threads)
          if (
            !thread.parked &&
            hostOf(effectiveCheckout(thread)) === machine.id &&
            (yield* store.listQueue(thread.id)).length > 0
          )
            waiting.add(thread.id);
        return [...waiting];
      });
    const look = Effect.gen(function* () {
      const now = Date.now();
      let threads: ReadonlyArray<Thread> | undefined;
      for (const { machine, kind } of measured()) {
        const id = HostId.make(machine.id);
        const before = open.get(machine.id);
        const wanted = remote.stops.wantedSince(id);
        const tracking =
          before === undefined
            ? machine.onlineSince === undefined && wanted !== undefined
            : before.readyAt === undefined;
        if (tracking) threads ??= yield* store.listThreads;
        const waiting =
          tracking && threads !== undefined ? yield* workWaitingOn(threads, machine) : [];
        const after = lookAtWake(
          before,
          {
            name: machine.name,
            kind,
            ...(machine.onlineSince === undefined ? {} : { onlineSince: machine.onlineSince }),
            ...(wanted === undefined ? {} : { wantedSince: wanted }),
            settled: !remote.stops.owes(id) && !remote.stops.holding(id),
            waiting,
          },
          now,
        );
        if (after === undefined) continue;
        const end = wakeEnd(after, now);
        if (end !== undefined) {
          open.delete(machine.id);
          yield* record(machine.id, closeWake(after, now, end));
        } else open.set(machine.id, after);
      }
    });
    const onWakeOf = (thread: Thread, act: (wake: OpenWake) => Effect.Effect<void>) =>
      Effect.suspend(() => {
        const wake = open.get(hostOf(effectiveCheckout(thread)));
        return wake === undefined || !isWakeTurn(wake, thread.id) ? Effect.void : act(wake);
      });
    const scope = yield* Effect.scope;
    const later = (effect: Effect.Effect<void>) => Effect.asVoid(Effect.forkIn(effect, scope));
    yield* runtimes.observe({
      onTurnStart: (thread) =>
        onWakeOf(thread, (wake) =>
          Effect.suspend(() => {
            const now = Date.now();
            const id = hostOf(effectiveCheckout(thread));
            open.delete(id);
            const onlineSince = remote.list().find((machine) => machine.id === id)?.onlineSince;
            const ready = lookAtWake(
              wake,
              {
                name: wake.machine,
                kind: wake.kind,
                ...(onlineSince === undefined ? {} : { onlineSince }),
                settled: true,
              },
              now,
            )!;
            return later(record(id, closeWake(ready, now, "turn")));
          }),
        ),
      onLimitWait: (thread, _wait, ended) =>
        onWakeOf(thread, (wake) =>
          Effect.sync(() => {
            open.set(
              hostOf(effectiveCheckout(thread)),
              limitOnWake(wake, ended === undefined, Date.now()),
            );
          }),
        ),
    });

    const summary = Effect.gen(function* () {
      const { spans, wakes, pauses } = kept.get();
      if (spans.length === 0 && wakes.length === 0) return;
      const now = Date.now();
      const over = (from: number) =>
        JSON.stringify({
          ...summarize(spans, wakes, from, now),
          pause: summarizePauses(pauses, from, now),
        });
      yield* Effect.logInfo("idle machine measurement").pipe(
        Effect.annotateLogs({ week: over(now - WEEK_MS), hour: over(now - 60 * 60_000) }),
      );
    });

    yield* sample.pipe(
      quietly("sample"),
      Effect.repeat(Schedule.spaced(SAMPLE_EVERY_MS)),
      Effect.forkScoped,
    );
    yield* look.pipe(
      Effect.andThen(pauser.follow),
      quietly("wake look"),
      Effect.repeat(Schedule.spaced(LOOK_EVERY)),
      Effect.forkScoped,
    );
    yield* summary.pipe(
      quietly("summary"),
      Effect.delay("5 minutes"),
      Effect.repeat(Schedule.spaced(SUMMARY_EVERY)),
      Effect.forkScoped,
    );
  }),
);

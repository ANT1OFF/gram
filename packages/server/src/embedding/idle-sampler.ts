import {
  activeJob,
  effectiveCheckout,
  hasRunningJob,
  hostOf,
  type Thread,
  type ThreadId,
  type ThreadWake,
  type WorkerLedgerEntry,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { RemoteHostsShape } from "../host/remote-hosts.ts";
import type { Orchestration } from "../orchestration/service.ts";
import type { ThreadStore } from "../persistence/thread-store.ts";
import type { ThreadPorts } from "../ports/service.ts";
import { restsOnModelUntil } from "../runtime/thread-error.ts";
import type { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import {
  addSample,
  classifyMachine,
  type IdleSpan,
  type IdleThreadFacts,
  type MachineKind,
} from "./idle-measure.ts";
import {
  type CandidateThread,
  hostPausesOn,
  type makeFirstSeen,
  type makeIdlePauser,
  type PauseCandidate,
  pauseCandidateOf,
} from "./idle-pause-live.ts";
import { releasableWorkers } from "./worker-machine-release.ts";

export type Machine = ReturnType<RemoteHostsShape["list"]>[number];

export const onDemandWorkerKind = (machine: Machine): MachineKind | undefined =>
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
  queued: number,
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
    queued,
    pendingRequests: summary.pendingRequests.length,
    background: (summary.background?.length ?? 0) + (thread.jobs?.filter(activeJob).length ?? 0),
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

/** What one sample of the worker machines reads and writes (`makeSampler`). */
export interface SamplerDeps {
  readonly remote: Pick<RemoteHostsShape, "connection">;
  readonly store: Pick<ThreadStore["Service"], "listThreads" | "listThreadWakes">;
  readonly orchestration: Pick<Orchestration["Service"], "ledger">;
  readonly runtimes: Pick<ThreadRuntimes["Service"], "summaryOf">;
  readonly ports: Pick<ThreadPorts["Service"], "terminalBusyNow"> | undefined;
  /** The measurement's spans, kept between samples. */
  readonly spans: {
    readonly get: () => ReadonlyArray<IdleSpan>;
    readonly set: (spans: ReadonlyArray<IdleSpan>, now: number) => Effect.Effect<void>;
  };
  readonly queued: ReturnType<typeof makeFirstSeen>;
  readonly pauser: Pick<ReturnType<typeof makeIdlePauser>, "consider">;
  /** The worker machines measured, each with its kind (`onDemandWorkerKind`). */
  readonly measured: () => ReadonlyArray<{ readonly machine: Machine; readonly kind: MachineKind }>;
  readonly now?: () => number;
}

/**
 * One sample of the worker machines (`IdleMeasureLive`, once a minute): each machine's span, from
 * its threads still at work, and its pause candidate, which the pauser considers. A queued item is
 * owed from the first sample that saw it (`queued`), but not while its thread is left alone since
 * its agent can't run its model (`restsOnModelUntil`): the machine would come back, or stay up, for
 * nothing.
 */
export const makeSampler = (deps: SamplerDeps) =>
  Effect.gen(function* () {
    const { remote, store, orchestration, runtimes, ports, spans: kept, queued, pauser } = deps;
    const machines = deps.measured();
    if (machines.length === 0) return;
    const now = deps.now?.() ?? Date.now();
    const online = new Set(
      machines.flatMap(({ machine }) => (machine.onlineSince === undefined ? [] : [machine.id])),
    );
    const threads = (yield* store.listThreads).filter(
      (thread) => !(thread.spawnedBy === undefined && thread.parked === true),
    );
    const entries = new Map<ThreadId, WorkerLedgerEntry>();
    const finished = new Set<ThreadId>();
    const workspaces = new Set(
      threads.flatMap((thread) => (thread.workspaceId !== undefined ? [thread.workspaceId] : [])),
    );
    for (const workspace of workspaces) {
      const ledger = yield* orchestration.ledger(workspace).pipe(Effect.option);
      if (Option.isNone(ledger)) continue;
      for (const id of releasableWorkers(ledger.value.features)) finished.add(id);
      for (const feature of ledger.value.features)
        for (const worker of feature.workers) entries.set(worker.threadId, worker);
    }
    const plainWakes = yield* store.listThreadWakes;
    let spans = kept.get();
    const candidates: PauseCandidate[] = [];
    for (const { machine, kind } of machines) {
      const up = online.has(machine.id);
      const atWork = threads.filter(
        (thread) =>
          hostOf(effectiveCheckout(thread)) === machine.id &&
          (hasRunningJob(thread) || !finished.has(thread.id)),
      );
      const each: IdleThreadFacts[] = [];
      const read: CandidateThread[] = [];
      for (const thread of atWork) {
        const summary = yield* runtimes.summaryOf(thread.id);
        if (summary === undefined) continue;
        const queue =
          restsOnModelUntil(thread.lastError, now) === undefined
            ? summary.queue.map((item) => item.id)
            : [];
        const terminalBusy =
          !up || ports === undefined ? undefined : yield* ports.terminalBusyNow(thread.id);
        const fact = facts(
          thread,
          summary,
          entries.get(thread.id),
          plainWakes.filter((wake) => wake.threadId === thread.id),
          terminalBusy,
          queue.length,
        );
        read.push({
          thread,
          wakesAt: fact.wakes.flatMap((wake) => (wake.at === undefined ? [] : [wake.at])),
          queued: queue,
        });
        if (up) each.push(fact);
      }
      spans = addSample(spans, { name: machine.name, kind }, classifyMachine(up, each), now);
      candidates.push(
        pauseCandidateOf(
          machine,
          kind,
          up && (yield* hostPausesOn(remote, machine.id)),
          spans.findLast((span) => span.machine === machine.name),
          read,
          (item) => queued.since(item, now),
          now,
        ),
      );
    }
    queued.endPass();
    yield* kept.set(spans, now);
    yield* pauser.consider(candidates);
  });

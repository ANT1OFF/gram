import {
  AppToolError,
  effectiveCheckout,
  hostOf,
  LOCAL_HOST_ID,
  sessionHostOf,
  type Thread,
  type WorkerEvent,
} from "@gram/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { ServerConfig } from "../config.ts";
import { EventHub } from "../events/event-hub.ts";
import { RemoteHosts } from "../host/remote-hosts.ts";
import { remoteObservation } from "../jobs/remote.ts";
import { WorkerHosts } from "../host/worker-host.ts";
import { observeTarget } from "../jobs/observe.ts";
import { jobOwnership } from "../jobs/ownership.ts";
import { scrubLine } from "../jobs/process.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import type { ConditionLook, WakeConditionSource } from "./conditions.ts";

const refuse = (message: string) => new AppToolError({ tool: "schedule_wake", message });
const unavailable = () =>
  refuse("Choose a process you own or a safe file in your checkout on this worker’s machine.");
const lost: ConditionLook = { met: true, facts: { state: "lost" } };
const pending: ConditionLook = { met: false };
const settings = { pollEvery: Duration.seconds(6), debounce: Duration.zero };

export const workerEventSources = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const hub = yield* EventHub;
  const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig));
  const remote = Option.getOrUndefined(yield* Effect.serviceOption(RemoteHosts));
  const hosts = Option.getOrUndefined(yield* Effect.serviceOption(WorkerHosts));
  const runtimes = yield* ThreadRuntimes;
  const ownership = yield* jobOwnership;
  const observe = (caller: Thread, target: WorkerEvent, seen?: Readonly<Record<string, string>>) =>
    Effect.gen(function* () {
      const { id: threadId } = caller;
      const checkout = effectiveCheckout(caller);
      const root = checkout.path;
      const hostId = hostOf(checkout);
      if (
        sessionHostOf(caller) !== hostId ||
        caller.machineMove ||
        (seen && (seen.hostId !== hostId || seen.root !== root))
      )
        return yield* unavailable();
      const baseline = seen?.baseline;
      const previous = baseline === undefined ? {} : { baseline };
      const adopting = target.kind === "processExited" && baseline === undefined;
      if (hostId === LOCAL_HOST_ID) {
        if (config?.headless || (target.host !== undefined && target.host !== "local"))
          return yield* unavailable();
        const value = yield* observeTarget({
          root,
          target,
          secrets: config?.secretPaths ?? [],
          ...previous,
          ...(adopting ? { adoption: yield* ownership.adoptionScope(threadId) } : {}),
        });
        return { hostId, root, baseline: value };
      }
      if (!hosts) return yield* unavailable();
      const currentHandle = Effect.suspend(() => runtimes.session(threadId)).pipe(
        Effect.map((session) => session.joinedSessionHandle),
        Effect.orElseSucceed(() => undefined),
      );
      const restored = hub
        .internalEvents(
          (event) =>
            (event.type === "thread.status" && event.threadId === threadId) ||
            (event.type === "thread.upsert" && event.thread.id === threadId),
          "restored worker observation",
        )
        .pipe(
          Stream.mapEffect(() => currentHandle),
          Stream.filter((handle): handle is string => !!handle),
          Stream.runHead,
          Effect.map(Option.getOrUndefined),
        );
      return yield* remoteObservation(
        hosts,
        hostId,
        remote?.watch,
        {
          threadId,
          root,
          target,
          ...previous,
          ...(adopting
            ? { otherCheckouts: yield* ownership.otherCheckouts(threadId, hostId) }
            : {}),
        },
        {
          current: currentHandle,
          restored: currentHandle.pipe(
            Effect.flatMap((handle) => (handle ? Effect.succeed(handle) : restored)),
          ),
        },
        seen,
      );
    }).pipe(Effect.mapError(unavailable));

  const source = <K extends WorkerEvent["kind"]>(kind: K): WakeConditionSource<K> => ({
    ...settings,
    kind,
    background: (wake) => !wake.seen?.job,
    ...(kind === "processExited"
      ? {
          changes: hub.internalEvents(
            (event) => event.type === "thread.upsert" && event.thread.jobs !== undefined,
            "job exit wakes",
          ),
        }
      : {}),
    arm: (caller, spec) =>
      Effect.gen(function* () {
        const target: WorkerEvent = spec;
        if (
          (target.host && scrubLine(target.host) !== target.host) ||
          (target.kind !== "processExited" && scrubLine(target.path) !== target.path) ||
          (target.kind === "fileContains" && scrubLine(target.marker) !== target.marker)
        )
          return yield* unavailable();
        if (target.kind === "processExited") {
          const hostId = hostOf(effectiveCheckout(caller));
          const job = caller.jobs?.find(
            (j) =>
              j.pid === target.pid &&
              j.state === "running" &&
              (j.hostId ?? LOCAL_HOST_ID) === hostId,
          );
          if (job) {
            if (target.host && target.host !== hostId && target.host !== job.host)
              return yield* unavailable();
            return { spec, seen: { job: job.id } };
          }
        }
        const seen = yield* observe(caller, target);
        if (target.kind !== "processExited") {
          if (seen.baseline === "matched")
            return yield* refuse("This file condition is already met.");
          if (seen.baseline !== "pending") return yield* unavailable();
        } else if (
          !/^[A-Za-z]{3} [A-Za-z]{3} [0-9]{1,2} [0-9:]{8} [0-9]{4}(?:@[0-9]{1,20})?$/.test(
            seen.baseline,
          )
        )
          return yield* unavailable();
        return { spec, seen };
      }),
    look: ({ threadId, seen, spec }) =>
      Effect.gen(function* () {
        const caller = yield* store.getThread(threadId).pipe(Effect.option);
        if (Option.isNone(caller)) return undefined;
        if (seen?.job) {
          const job = caller.value.jobs?.find((row) => row.id === seen.job);
          if (job?.state === "running") return pending;
          if (!job || job.state === "lost") return lost;
          const facts: Record<string, string> = { state: job.state };
          if (job.code !== undefined) facts.code = String(job.code);
          if (job.signal) facts.signal = job.signal;
          return { met: true as const, facts };
        }
        if (caller.value.machineMove) return undefined;
        if (!seen?.baseline) return lost;
        const found = yield* observe(caller.value, spec, seen).pipe(Effect.option);
        if (Option.isNone(found) || found.value.baseline !== "matched") return lost;
        return { met: true as const, facts: { matched: "yes" } };
      }),
  });
  return [source("processExited"), source("fileExists"), source("fileContains")] as const;
});

export const lockReleasedSource = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const hub = yield* EventHub;
  const lockOf = (caller: Thread, name: string) =>
    Effect.gen(function* () {
      if (!caller.workspaceId) return undefined;
      const state = yield* store.getWorkspace(caller.workspaceId);
      return state.resourceLocks?.find((lock) => lock.name === name);
    });
  const source: WakeConditionSource<"lockReleased"> = {
    kind: "lockReleased",
    pollEvery: Duration.minutes(1),
    debounce: Duration.zero,
    arm: (caller, spec) =>
      Effect.gen(function* () {
        const lock = yield* lockOf(caller, spec.name).pipe(Effect.mapError(unavailable));
        if (!caller.workspaceId || !lock?.holders.length)
          return yield* refuse("This workspace lock is not held.");
        return { spec, seen: { workspace: caller.workspaceId, releases: String(lock.releases) } };
      }),
    look: ({ threadId, spec, seen }) =>
      Effect.gen(function* () {
        const caller = yield* store.getThread(threadId);
        if (!caller.workspaceId || caller.workspaceId !== seen?.workspace) return lost;
        const lock = yield* lockOf(caller, spec.name);
        if (lock?.holders.length && String(lock.releases) === seen.releases) return pending;
        return { met: true as const, facts: { released: spec.name } };
      }).pipe(Effect.orElseSucceed(() => undefined)),
    changes: hub.internalEvents(
      (event) => event.type === "orchestration.changed",
      "lock release wakes",
    ),
  };
  return source;
});

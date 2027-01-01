import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { makeMachineTurns } from "../embedding/machine-turns.ts";
import { startMovingAsked } from "../embedding/signed-in-moves.ts";
import { SignedInWorkers } from "../embedding/signed-in-workers.ts";
import { ObjectStore } from "../embedding/object-store.ts";
import { EventHub } from "../events/event-hub.ts";
import { makeMemoryNotices } from "../host/memory-notices.ts";
import { startMemoryReports } from "../host/memory-reports.ts";
import type { RemoteHostsShape } from "../host/remote-hosts.ts";
import { UPKEEP_FRESH_MS } from "../host/status-check.ts";
import { resumeOwedMachines } from "../host/resume-owed.ts";
import { cancelStop, prepareStop, readyOnGoing } from "../host/stop-resume.ts";
import { startThreadChanges } from "../host/thread-changes.ts";
import { startThreadOutlines } from "../host/thread-outline.ts";
import { startUnsavedNotices } from "../host/unsaved-notices.ts";
import { startWipKeeper } from "../host/wip-keeper.ts";
import { Orchestration } from "../orchestration/service.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";

/** What the joined machines' upkeep reads and changes. */
export type MachineUpkeepDeps = Parameters<typeof startWipKeeper>[0] &
  Parameters<typeof resumeOwedMachines>[0] & {
    readonly hosts: RemoteHostsShape;
    readonly store: Pick<ThreadStoreShape, "getWorkspace">;
    readonly runtimes: Pick<
      ThreadRuntimesShape,
      "commandThreadsOn" | "sendNotice" | "snapshot" | "summaryOf"
    >;
  };

/**
 * What looks after joined machines beside the routes, for as long as the scope lasts: their
 * threads' work kept while they work (`startWipKeeper`) and what it changed kept in the object
 * store (`startThreadChanges`) beside what a message to them can name (`startThreadOutlines`), a
 * machine readied as its host says it goes (`readyOnGoing`), the machines owed a resume resumed (`resumeOwedMachines`), and, in the desktop
 * app, the hosted worker machines their provider asks to move moved (`startMovingAsked`).
 */
export const startMachineUpkeep = (deps: MachineUpkeepDeps) =>
  Effect.gen(function* () {
    const objects = yield* ObjectStore;
    yield* startThreadChanges({ stops: deps.hosts.stops, store: deps.store, objects });
    const hub = yield* Effect.serviceOption(EventHub);
    if (Option.isSome(hub)) {
      yield* startThreadOutlines({
        hosts: deps.hosts,
        store: deps.store,
        runtimes: deps.runtimes,
        objects,
        hub: hub.value,
      });
      yield* startUnsavedNotices({ stops: deps.hosts.stops, store: deps.store, hub: hub.value });
    }
    yield* startWipKeeper(deps);
    const off = deps.hosts.onGoing(readyOnGoing(deps));
    yield* Effect.addFinalizer(() => Effect.sync(off));
    yield* resumeOwedMachines(deps);
    const orchestration = Option.getOrUndefined(yield* Effect.serviceOption(Orchestration));
    yield* startMemoryReports(
      deps.hosts,
      deps.runtimes.commandThreadsOn,
      Option.isNone(hub)
        ? () => Effect.void
        : makeMemoryNotices({ ...deps, hub: hub.value, orchestration }),
    );
    const signedIn = Option.getOrUndefined(yield* Effect.serviceOption(SignedInWorkers));
    if (signedIn?.port.available !== true)
      return yield* Effect.logInfo(
        "hosted worker machines aren't looked at for their provider's asks to move them: no desktop app",
      );
    const turns = makeMachineTurns(yield* Clock.currentTimeMillis);
    yield* deps.runtimes.observe({
      onTurnEnd: (thread) =>
        Clock.currentTimeMillis.pipe(Effect.map((at) => turns.ended(thread, at))),
    });
    yield* startMovingAsked({
      port: signedIn.port,
      machines: () => deps.hosts.list(undefined, UPKEEP_FRESH_MS),
      turns: (id) =>
        Effect.zipWith(deps.runtimes.snapshot, Clock.currentTimeMillis, (threads, now) =>
          turns.of(id, threads, now),
        ),
      prepare: (id, { force }) => prepareStop(deps, id, { force }),
      readied: (id) => deps.hosts.stops.holding(id),
      takeBack: (id) => cancelStop(deps, id),
    });
  });

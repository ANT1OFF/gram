import { embeddingOn, type WorkspaceState } from "@gram/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { EventHub } from "../events/event-hub.ts";
import { Orchestration } from "../orchestration/service.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { Routines } from "../routines/routines.ts";
import { EventSink, type SinkRecord } from "./event-sink.ts";
import { onWorkspacePrivacy, privacyOfWorkspace } from "./readable-by.ts";
import { describeWorkspace, fittedDescription } from "./workspace-description.ts";

const SETTLE = Duration.seconds(1);
const RETRY_MAX = Duration.minutes(1);

const CHANGES: ReadonlySet<string> = new Set([
  "orchestration.changed",
  "routines.changed",
  "workspaces.changed",
  "settings.changed",
]);

/**
 * Tells the event sink how each workspace works (`workspace.described`): all of them at the
 * server's start, then each about a second after it changed, if what was told of it differs. A
 * receiver then answers a read of it by itself, so the event says who may read it too. A receiver
 * that doesn't say it takes these is told nothing, and all once it does.
 */
export const WorkspaceDescriptionsLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const sink = Option.getOrElse(yield* Effect.serviceOption(EventSink), () => EventSink.off);
    const hub = Option.getOrUndefined(yield* Effect.serviceOption(EventHub));
    const orchestration = Option.getOrUndefined(yield* Effect.serviceOption(Orchestration));
    const routines = Option.getOrUndefined(yield* Effect.serviceOption(Routines));
    if (sink === EventSink.off || hub === undefined) return;
    if (orchestration === undefined || routines === undefined) return;
    const store = yield* ThreadStore;
    const describe = describeWorkspace({ store, orchestration, routines });
    const wake = yield* Queue.sliding<true>(1);
    const moved = new Set<string>();
    let all = true;
    let taken = false;
    const told = new Map<string, string>();
    let toldOf: string | undefined;

    const eventOf = (state: WorkspaceState, workspaces: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const { id, orchestratorThreadId } = state.workspace;
        const fitted = fittedDescription(yield* describe(state));
        const privacy = privacyOfWorkspace(id, orchestratorThreadId);
        return {
          type: "workspace.described",
          workspaceId: id,
          data: {
            id,
            workspaces,
            ...(privacy === undefined
              ? {}
              : { readableBy: privacy.readableBy, readers: [...privacy.readers].toSorted() }),
            ...fitted,
          },
        } satisfies SinkRecord;
      });

    const tell = Effect.gen(function* () {
      if (!taken || !embeddingOn(yield* store.getSettings)) {
        told.clear();
        toldOf = undefined;
        all = true;
        return true;
      }
      const states = yield* orchestration.listWorkspaces;
      const every = all;
      const asked = new Set(moved);
      let whole = true;
      all = false;
      moved.clear();
      const workspaces = states.map(({ workspace }) => workspace.id);
      for (const id of told.keys()) if (!workspaces.some((each) => each === id)) told.delete(id);
      for (const state of states) {
        const { id } = state.workspace;
        if (!every && !asked.has(id)) continue;
        yield* Effect.gen(function* () {
          const event = yield* eventOf(state, workspaces);
          const { workspaces: _named, ...said } = event.data;
          const now = JSON.stringify(said);
          if (told.get(id) === now) return;
          yield* sink.record(event);
          told.set(id, now);
          toldOf = JSON.stringify(workspaces);
        }).pipe(
          Effect.catchCause((cause) => {
            moved.add(id);
            whole = false;
            return Effect.logWarning("event sink: a workspace could not be described", cause);
          }),
        );
      }
      if (toldOf === JSON.stringify(workspaces)) return whole;
      yield* sink.record({ type: "workspace.described", data: { workspaces } });
      toldOf = JSON.stringify(workspaces);
      return whole;
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("event sink: the workspaces could not be described", cause).pipe(
          Effect.as(false),
        ),
      ),
    );

    const stop = onWorkspacePrivacy((workspaceId) => {
      moved.add(workspaceId);
      Queue.offerUnsafe(wake, true);
    });
    yield* Effect.addFinalizer(() => Effect.sync(stop));
    const stopTaken = sink.onDescriptionsTaken((now) => {
      taken = now;
      all = true;
      Queue.offerUnsafe(wake, true);
    });
    yield* Effect.addFinalizer(() => Effect.sync(stopTaken));
    yield* hub
      .internalEvents((event) => CHANGES.has(event.type), "workspace descriptions")
      .pipe(
        Stream.runForEach((event) => {
          if (event.type === "orchestration.changed" || event.type === "routines.changed")
            moved.add(event.workspaceId);
          else all = true;
          return Queue.offer(wake, true);
        }),
        Effect.forkScoped({ startImmediately: true }),
      );
    let retry = SETTLE;
    yield* Effect.gen(function* () {
      yield* Queue.take(wake);
      yield* Effect.sleep(SETTLE);
      if (yield* tell) {
        retry = SETTLE;
        return;
      }
      yield* Queue.offer(wake, true).pipe(Effect.delay(retry), Effect.forkScoped);
      retry = Duration.min(Duration.times(retry, 2), RETRY_MAX);
    }).pipe(Effect.forever, Effect.forkScoped);
  }),
);

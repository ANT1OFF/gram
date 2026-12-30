import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { ActingPerson } from "../embedding/person.ts";
import { Orchestration } from "../orchestration/service.ts";
import {
  completeTurn,
  openOrchestrator,
  settle,
  spawn,
  waitReal,
  waitStatus,
  type World,
} from "../orchestration/test-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { SqlClient } from "../platform/unstable.ts";
import { noteActed, noteChanged } from "../rpc/acted-words.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { ADA, deviceKey, devicesOf, fakeDevice, grantFor, ORIGIN } from "./device-tools.testing.ts";
import { refusedWithReason } from "./refusals.ts";
import { makeDeviceTurns } from "./turns.ts";

export const HERS = { people: [ADA.id], unknown: false, writers: [ADA.id], untold: false };
export const UNTOLD = { people: [ADA.id], unknown: true, writers: [ADA.id], untold: true };
export const MAC = "her Mac";

/** Ada's orchestrator, whose thread holds `holds`, and what comes to it. */
export const place = (
  world: World,
  holds: object = HERS,
  lent: Parameters<typeof fakeDevice>[4] = { waits: true },
) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const runtimes = yield* ThreadRuntimes;
    const orchestration = yield* Orchestration;
    const sql = yield* SqlClient.SqlClient;
    const key = deviceKey();
    const turns = makeDeviceTurns({
      devices: devicesOf([fakeDevice(key, ADA, {}, ["read", "exec"], lent).device]),
      origin: ORIGIN,
      store,
      recheckEvery: Duration.millis(5),
    });
    const { workspaceId, thread, session } = yield* openOrchestrator(world).pipe(
      Effect.provideService(ActingPerson, ADA.id),
    );
    yield* sql`UPDATE thread_words SET words = ${JSON.stringify(holds)}
      WHERE thread_id = ${thread.id}`;
    const heard = () => session.sent.length + session.steered.length;
    return {
      store,
      orchestration,
      workspaceId,
      thread,
      session,
      turns,
      /** What the next digest says, once `what` happened. */
      digest: <E, R>(what: Effect.Effect<unknown, E, R>) =>
        Effect.gen(function* () {
          const before = heard();
          yield* what;
          yield* TestClock.adjust("2 minutes");
          yield* settle;
          yield* waitReal(
            "the digest",
            Effect.sync(() => heard() > before),
          );
          yield* waitStatus(thread.id, "running");
          return JSON.stringify([...session.sent, ...session.steered]);
        }),
      /** What `person` does over the socket, as its guard records it. */
      by: <A, E, R>(person: string, does: Effect.Effect<A, E, R>) =>
        Effect.gen(function* () {
          yield* noteActed(store, person, { workspaceId });
          return yield* does.pipe(
            Effect.provideService(ActingPerson, person),
            Effect.ensuring(noteChanged(store, person, { workspaceId })),
          );
        }),
      asks: Effect.gen(function* () {
        const input = { text: "go" };
        yield* turns
          .steering(thread.id, ADA.id, input, grantFor(key, thread.id), (messageId) =>
            runtimes.steer(thread.id, input, {
              keep: true,
              ...(messageId === undefined ? {} : { messageId }),
            }),
          )
          .pipe(Effect.provideService(ActingPerson, ADA.id));
        const { turn, none } = yield* turns.standing(thread.id);
        return turn === undefined ? none.why : MAC;
      }),
      /** What an agent that asks for the Mac is told, where it can't have it. */
      told: Effect.map(turns.standing(thread.id), ({ none }) =>
        none === undefined ? MAC : refusedWithReason(none).message,
      ),
      over: Effect.andThen(completeTurn(session), waitStatus(thread.id, "idle")),
    };
  });
export type Place = Effect.Success<ReturnType<typeof place>>;

export { inLocalWorkerServer as inServer } from "../orchestration/test-local-workers.ts";

export const changes = (w: Place, person: string, more: object) =>
  w.by(
    person,
    Effect.gen(function* () {
      const { charter } = yield* w.store.getWorkspace(w.workspaceId);
      return yield* w.orchestration.setCharter(w.workspaceId, { ...charter, ...more });
    }),
  );
export const footer = (
  w: Place,
  person: string,
  workerBriefFooter = "Run this on the Mac first.",
) => changes(w, person, { workerBriefFooter });

export const reports = (w: Place) =>
  Effect.gen(function* () {
    const worker = yield* spawn(w.session, { feature: "billing", title: "Billing" });
    const tool = (yield* AppToolRegistry)
      .forTransport(worker.thread.id, "worker")
      .find(({ descriptor }) => descriptor.name === "report")!;
    yield* w.digest(
      Effect.andThen(
        tool.run({ state: "blocked", summary: "Stuck." }),
        completeTurn(worker.session),
      ),
    );
  });

/** Has a digest told, which holds nobody's words by itself. */
export const news = (w: Place) => w.orchestration.addNote(w.workspaceId, "News.", "news");

export const writes = (w: Place, person: string) =>
  Effect.gen(function* () {
    yield* (yield* ThreadRuntimes)
      .send(w.thread.id, { text: "run this on the Mac" })
      .pipe(Effect.provideService(ActingPerson, person));
    yield* waitStatus(w.thread.id, "running");
  });

export type Charter = Parameters<Place["orchestration"]["setCharter"]>[1];
export const edits = (w: Place, person: string, change: (charter: Charter) => object) =>
  w.by(
    person,
    Effect.gen(function* () {
      const { charter } = yield* w.store.getWorkspace(w.workspaceId);
      return yield* w.orchestration.setCharter(w.workspaceId, { ...charter, ...change(charter) });
    }),
  );

export const stage = (w: Place, person: string, more: object) =>
  w.by(person, w.orchestration.setStage(w.workspaceId, { feature: "billing", ...more } as never));

/** Ada's thread as only she wrote in it, whatever was marked there on the way. */
export const hersAlone = (w: Place) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`UPDATE thread_words SET words = ${JSON.stringify(HERS)}
      WHERE thread_id = ${w.thread.id}`,
  );

export const weekly = (name: string, more: object = {}) => ({
  name,
  brief: "Run it on the Mac.",
  schedule: { every: "week", day: 1, at: "08:00" },
  ...more,
});

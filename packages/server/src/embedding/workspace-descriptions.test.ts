import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import type { SinkBatch, SinkEvent } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventHub } from "../events/event-hub.ts";
import { hasGit } from "../git/test-repo.ts";
import { Orchestration } from "../orchestration/service.ts";
import { makeWorld, openOrchestrator, withServer } from "../orchestration/test-harness.ts";
import { endpoint, eventually, setHosted } from "./acceptance-harness.ts";
import { EventSink, type EventSinkShape, makeEventSink, type SinkRecord } from "./event-sink.ts";
import { noteReaders, notePrivacy } from "./readable-by.ts";
import { WorkspaceDescriptionsLive } from "./workspace-descriptions.ts";

interface Said {
  readonly id?: string;
  readonly workspaces: ReadonlyArray<string>;
  readonly readableBy?: string;
  readonly readers?: ReadonlyArray<string>;
  readonly description?: { readonly settings: Record<string, unknown>; readonly paused: boolean };
}

/** The readers each description among `events` names. */
const readersIn = (events: ReadonlyArray<SinkEvent>) =>
  events
    .filter(({ type }) => type === "workspace.described")
    .map(({ data }) => (data as unknown as Said).readers);

type Read = "listWorkspaces" | "ledger";

/**
 * What a server's descriptions tell a sink, over its own orchestration. `failNext` has the next
 * read of that kind fail.
 */
const toldTo = (sink: Partial<EventSinkShape>) =>
  Effect.gen(function* () {
    const records: Array<SinkRecord> = [];
    const orchestration = yield* Orchestration;
    let failing: Read | undefined;
    const once = <A, E, R>(read: Read, real: Effect.Effect<A, E, R>) =>
      Effect.suspend(() => {
        if (failing !== read) return real;
        failing = undefined;
        return Effect.die(new Error("busy"));
      });
    yield* Layer.build(
      WorkspaceDescriptionsLive.pipe(
        Layer.provide(
          Layer.merge(
            Layer.succeed(EventSink, {
              ...EventSink.off,
              record: (event) => Effect.sync(() => void records.push(event)),
              ...sink,
            }),
            Layer.succeed(Orchestration, {
              ...orchestration,
              listWorkspaces: once("listWorkspaces", orchestration.listWorkspaces),
              ledger: (id) => once("ledger", orchestration.ledger(id)),
            }),
          ),
        ),
      ),
    );
    const said = () => records.map(({ data }) => data as unknown as Said);
    const until = (what: string, is: (last: Said | undefined) => boolean) =>
      eventually(
        what,
        Effect.sync(() => is(said().at(-1))),
      );
    const failNext = (read: Read) => {
      failing = read;
      return () => failing === undefined;
    };
    return { records, said, until, failNext };
  });
const told = toldTo({});

describe.skipIf(!hasGit)("how a workspace works, told to the event sink", () => {
  it.live("tells all at the start, then a workspace again only when it differs", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { workspaceId } = yield* openOrchestrator(world);
          const orchestration = yield* Orchestration;
          yield* setHosted(true);
          const { records, said, until } = yield* told;
          yield* until("the first description", (last) => last?.id === workspaceId);
          expect(records[0]).toMatchObject({
            type: "workspace.described",
            workspaceId,
            data: { id: workspaceId, workspaces: [workspaceId], description: { paused: false } },
          });
          expect(said()[0]).not.toHaveProperty("readableBy");

          yield* orchestration.editCharter(workspaceId, (charter) => ({
            ...charter,
            maxConcurrentWorkers: 3,
          }));
          yield* until(
            "the changed setting",
            (last) => last?.description?.settings["maxConcurrentWorkers"] === 3,
          );
          const before = records.length;
          yield* orchestration.editCharter(workspaceId, (charter) => ({ ...charter }));
          yield* orchestration.setPaused(workspaceId, true);
          yield* until("the pause", (last) => last?.description?.paused === true);
          expect(records.length).toBe(before + 1);
        }),
      );
    }),
  );

  it.live("tells nothing while hosted features are off, and all once they are on", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { workspaceId } = yield* openOrchestrator(world);
          const { records, until } = yield* told;
          yield* Effect.sleep("1500 millis");
          expect(records).toEqual([]);
          yield* setHosted(true);
          yield* (yield* EventHub).publish({ type: "settings.changed" });
          yield* until("the first description", (last) => last?.id === workspaceId);
        }),
      );
    }),
  );

  it.live("tells who may read it as soon as that changes, with nothing else changed", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { workspaceId } = yield* openOrchestrator(world);
          yield* setHosted(true);
          const { until } = yield* told;
          yield* until("the first description", (last) => last?.id === workspaceId);
          const thread = {
            id: "a-private-one" as ThreadId,
            readableBy: "user-7",
            workspaceId,
            readers: ["user-8"],
          };
          notePrivacy(thread);
          yield* until(
            "its person and reader",
            (last) => last?.readableBy === "user-7" && last.readers?.join() === "user-8",
          );
          noteReaders({ ...thread, readers: [] });
          yield* until(
            "the reader taken out",
            (last) => last?.readableBy === "user-7" && last.readers?.length === 0,
          );
        }),
      );
    }),
  );

  for (const read of ["listWorkspaces", "ledger"] as const)
    it.live(`tells that a reader was taken out though ${read} failed just then`, () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { workspaceId } = yield* openOrchestrator(world);
            yield* setHosted(true);
            const { until, failNext } = yield* told;
            const thread = {
              id: `private-${read}` as ThreadId,
              readableBy: "user-7",
              workspaceId,
              readers: ["user-8"],
            };
            notePrivacy(thread);
            yield* until("its reader", (last) => last?.readers?.join() === "user-8");
            const failed = failNext(read);
            noteReaders({ ...thread, readers: [] });
            yield* until("the reader taken out", (last) => last?.readers?.length === 0);
            expect(failed()).toBe(true);
          }),
        );
      }),
    );

  it.live("tells nothing to a receiver that doesn't take it, and all each time one does", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { workspaceId } = yield* openOrchestrator(world);
          const orchestration = yield* Orchestration;
          yield* setHosted(true);
          let say: ((taken: boolean) => void) | undefined;
          const { records, until } = yield* toldTo({
            onDescriptionsTaken: (listener) => {
              say = listener;
              listener(false);
              return () => undefined;
            },
          });
          yield* Effect.sleep("1500 millis");
          expect(records).toEqual([]);
          say?.(true);
          yield* until("the first description", (last) => last?.id === workspaceId);

          const before = records.length;
          say?.(false);
          yield* orchestration.setPaused(workspaceId, true);
          yield* Effect.sleep("1500 millis");
          expect(records.length).toBe(before);
          say?.(true);
          yield* until("what changed meanwhile", (last) => last?.description?.paused === true);
        }),
      );
    }),
  );

  it.live("tells all at a start with nothing else to send, by the answer to `sink.started`", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const dir = yield* Effect.acquireRelease(
        Effect.sync(() => mkdtempSync(join(tmpdir(), "gram-descriptions-"))),
        (made) => Effect.sync(() => rmSync(made, { recursive: true, force: true })),
      );
      const held: Array<SinkEvent> = [];
      let beforeAnswer: (() => void) | undefined;
      const { url } = yield* endpoint<SinkBatch>(({ events }) => {
        for (const event of events) if (event.seq === held.length + 1) held.push(event);
        beforeAnswer?.();
        return { json: { ack: held.length, takes: ["workspace.described"] } };
      });
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { workspaceId } = yield* openOrchestrator(world);
          yield* setHosted(true);
          const thread = {
            id: "private-at-start" as ThreadId,
            readableBy: "user-7",
            workspaceId,
            readers: ["user-8"],
          };
          notePrivacy(thread);
          /** A server's sink from its start until it has described a workspace, and then its end. */
          const start = Effect.gen(function* () {
            const from = held.length;
            yield* Layer.build(
              WorkspaceDescriptionsLive.pipe(
                Layer.provide(
                  Layer.effect(
                    EventSink,
                    makeEventSink({
                      endpoint: { url, token: "sink-token" },
                      file: join(dir, "event-sink.db"),
                      on: Effect.succeed(true),
                      threads: Effect.succeed([]),
                    }),
                  ),
                ),
              ),
            );
            yield* eventually(
              "a description",
              Effect.sync(() => readersIn(held.slice(from)).length > 0),
            );
            yield* Effect.sleep("200 millis");
            return held.slice(from);
          }).pipe(Effect.scoped);

          expect(readersIn(yield* start)).toEqual([["user-8"]]);
          // All of it is acknowledged now. A reader is taken out before the next start's first answer.
          beforeAnswer = () => noteReaders({ ...thread, readers: [] });
          const second = yield* start;
          expect(second.map(({ type }) => type)).toEqual(["sink.started", "workspace.described"]);
          expect(readersIn(second)).toEqual([[]]);
        }),
      );
    }),
  );
});

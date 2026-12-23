import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { hasGit } from "../git/test-repo.ts";
import {
  stopSilently,
  makeWorld,
  openOrchestrator,
  spawn,
  waitStatus,
  withServer,
} from "../orchestration/test-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { EmbedInbound, type EmbedHandler } from "./inbound.ts";
import { notePrivacy, ONLY_READS } from "./readable-by.ts";
import { ThreadChangeInboundLive } from "./thread-change.ts";

const person = { id: "user-7", name: "Ada" };

/** The route's own handler over a server's threads, without its HTTP and token. */
const served = Effect.gen(function* () {
  const handlers = new Map<string, EmbedHandler>();
  yield* Layer.build(
    ThreadChangeInboundLive.pipe(
      Layer.provide(
        Layer.succeed(EmbedInbound, {
          route: (_method, name, handler) => Effect.sync(() => void handlers.set(name, handler)),
          respond: () => Effect.succeed(undefined),
        }),
      ),
    ),
  );
  const handler = handlers.get("thread-change")!;
  return (threadId: ThreadId | string, change: unknown, as: unknown = person) =>
    handler({ person: as, threadId, change }).pipe(
      Effect.map(({ status, body }) => ({ status, error: (body as { error?: string }).error })),
    );
});

describe.skipIf(!hasGit)("a thread changed by a person signed in outside", () => {
  it.effect("is closed once it is at rest, brought back, renamed and labelled", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { session: orchestrator } = yield* openOrchestrator(world);
          const worker = yield* spawn(orchestrator, { feature: "msi" });
          const store = yield* ThreadStore;
          const change = yield* served;
          const { id } = worker.thread;

          yield* waitStatus(id, "running");
          expect((yield* change(id, { archived: true })).status).toBe(409);
          expect((yield* store.getThread(id)).parked).toBe(false);
          yield* stopSilently(worker.session);
          yield* waitStatus(id, "idle");

          expect((yield* change(id, { archived: true })).status).toBe(200);
          expect((yield* store.getThread(id)).parked).toBe(true);
          expect((yield* change(id, { archived: false, title: " New name " })).status).toBe(200);
          expect(yield* store.getThread(id)).toMatchObject({
            parked: false,
            title: "New name",
            userNamed: true,
          });

          const refused = yield* change(id, { label: "No such", title: "Never" });
          expect(refused.status).toBe(409);
          expect((yield* store.getThread(id)).title).toBe("New name");
          const [label] = yield* store.listLabels;
          if (label !== undefined) {
            expect((yield* change(id, { label: label.name.toUpperCase() })).status).toBe(200);
            expect((yield* store.getThread(id)).labels).toEqual([label.id]);
          }
          expect((yield* change(id, { label: null })).status).toBe(200);
          expect((yield* store.getThread(id)).labels).toEqual([]);

          const recorded = yield* store.listActorEvents({ limit: 20 });
          const mine = recorded.filter(({ action }) => action === "thread.change");
          expect(mine.length).toBeGreaterThanOrEqual(3);
          expect(mine.every(({ actor }) => actor.id === person.id)).toBe(true);
        }),
      );
    }),
  );

  it.effect("isn't changed by a reader, for a stranger, or as an orchestrator's close", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { thread, workspaceId } = yield* openOrchestrator(world);
          const change = yield* served;
          expect((yield* change(thread.id, { archived: true })).status).toBe(409);
          expect((yield* change("nowhere", { title: "x" })).status).toBe(404);
          for (const wrong of [{}, { title: " " }, { pinned: true }, undefined])
            expect((yield* change(thread.id, wrong)).status).toBe(400);
          notePrivacy({ id: thread.id, readableBy: "user-1", readers: [person.id], workspaceId });
          expect(yield* change(thread.id, { title: "x" })).toEqual({
            status: 409,
            error: ONLY_READS,
          });
          expect((yield* change(thread.id, { title: "x" }, { id: "user-9" })).status).toBe(404);
          expect((yield* change(thread.id, { title: "x" }, { id: "user-1" })).status).toBe(200);
        }),
      );
    }),
  );
});

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { hasGit } from "../git/test-repo.ts";
import { makeWorld, openOrchestrator, withServer } from "../orchestration/test-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { EmbedInbound, type EmbedHandler } from "./inbound.ts";
import { notePrivacy, ONLY_READS } from "./readable-by.ts";
import { WorkspaceControlsInboundLive } from "./workspace-controls.ts";

const person = { id: "user-7", name: "Ada" };

interface Shown {
  readonly id: string;
  readonly paused: boolean;
  readonly settings: Record<string, unknown>;
  readonly routines: ReadonlyArray<{ readonly routine: Record<string, unknown> }>;
}

/** The route's own handler over a server's orchestration, without its HTTP and token. */
const served = Effect.gen(function* () {
  const handlers = new Map<string, EmbedHandler>();
  yield* Layer.build(
    WorkspaceControlsInboundLive.pipe(
      Layer.provide(
        Layer.succeed(EmbedInbound, {
          route: (_method, name, handler) => Effect.sync(() => void handlers.set(name, handler)),
          respond: () => Effect.succeed(undefined),
        }),
      ),
    ),
  );
  const handler = handlers.get("workspace-controls")!;
  return (control?: Record<string, unknown>, more: Record<string, unknown> = {}) =>
    handler({ person, ...(control === undefined ? {} : { control }), ...more }).pipe(
      Effect.map(({ status, body }) => ({
        status,
        error: (body as { error?: string }).error,
        workspace: (body as { workspaces?: ReadonlyArray<Shown> }).workspaces?.[0],
      })),
    );
});

describe.skipIf(!hasGit)("a workspace's controls for a person signed in outside", () => {
  it.effect("changes settings, and refuses a value or a field the charter doesn't take", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { workspaceId } = yield* openOrchestrator(world);
          const call = yield* served;
          const before = yield* call();
          expect(before.status).toBe(200);
          expect(before.workspace?.id).toBe(workspaceId);

          const changed = yield* call({
            action: "settings.change",
            changes: { maxConcurrentWorkers: 3, workerBriefFooter: "Test first." },
          });
          expect(changed.workspace?.settings).toMatchObject({
            maxConcurrentWorkers: 3,
            workerBriefFooter: "Test first.",
          });
          const cleared = yield* call({
            action: "settings.change",
            changes: { workerBriefFooter: null },
          });
          expect(cleared.workspace?.settings).not.toHaveProperty("workerBriefFooter");
          for (const changes of [
            { maxConcurrentWorkers: 0 },
            { maxConcurrentWorkers: null },
            { noSuchSetting: true },
            { routines: [] },
          ])
            expect((yield* call({ action: "settings.change", changes })).status).toBe(409);
          expect((yield* call()).workspace?.settings).toMatchObject({ maxConcurrentWorkers: 3 });

          const store = yield* ThreadStore;
          const recorded = yield* store.listActorEvents({ limit: 10 });
          expect(recorded.map(({ action, actor }) => [action, actor.id])).toEqual([
            ["workspace.settings.change", "user-7"],
            ["workspace.settings.change", "user-7"],
          ]);
        }),
      );
    }),
  );

  it.effect(
    "saves a routine, changes only what is given, turns it off and on, and removes it",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            yield* openOrchestrator(world);
            const call = yield* served;
            const routineAfter = (control: Record<string, unknown>) =>
              Effect.map(call(control), ({ workspace }) => workspace?.routines[0]?.routine);
            const schedule = { every: "hours", hours: 6 };
            const made = yield* routineAfter({
              action: "routine.save",
              routine: { name: "Triage", brief: "Look at CI.", schedule },
            });
            expect(made).toMatchObject({ name: "Triage", brief: "Look at CI.", schedule });
            const off = yield* routineAfter({
              action: "routine.save",
              routine: { name: "triage", off: true },
            });
            expect(off).toMatchObject({ id: made?.["id"], brief: "Look at CI.", off: true });
            const event = yield* routineAfter({
              action: "routine.save",
              routine: { id: made?.["id"], off: false, on: { event: "prReady" } },
            });
            expect(event).toMatchObject({ on: { event: "prReady" } });
            expect(event).not.toHaveProperty("schedule");
            expect(event).not.toHaveProperty("off");
            expect(
              (yield* call({ action: "routine.save", routine: { id: "gone", off: true } })).status,
            ).toBe(409);
            expect((yield* call({ action: "routine.run", routine: "nothing" })).status).toBe(409);
            const removed = yield* call({ action: "routine.remove", routine: "Triage" });
            expect(removed.workspace?.routines).toEqual([]);
          }),
        );
      }),
  );

  it.effect("pauses and resumes, and refuses what isn't a control or a workspace", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          yield* openOrchestrator(world);
          const call = yield* served;
          expect((yield* call({ action: "pause", paused: true })).workspace?.paused).toBe(true);
          expect((yield* call({ action: "pause", paused: false })).workspace?.paused).toBe(false);
          expect((yield* call({ action: "workspace.remove" })).status).toBe(400);
          expect(
            (yield* call({ action: "pause", paused: true }, { workspaceId: "elsewhere" })).status,
          ).toBe(404);
          expect((yield* call(undefined, { person: { name: "nobody" } })).status).toBe(400);
        }),
      );
    }),
  );

  it.effect("shows a private workspace to a reader of it, and lets only its person change it", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { workspaceId, thread } = yield* openOrchestrator(world);
          notePrivacy({ id: thread.id, readableBy: "user-1", readers: [person.id], workspaceId });
          const call = yield* served;
          const before = yield* call();
          expect(before.workspace?.id).toBe(workspaceId);
          const schedule = { every: "hours", hours: 6 };
          const controls = [
            { action: "settings.change", changes: { maxConcurrentWorkers: 3 } },
            { action: "pause", paused: true },
            { action: "routine.save", routine: { name: "Triage", brief: "Look.", schedule } },
          ];
          for (const control of controls)
            expect(yield* call(control)).toMatchObject({ status: 409, error: ONLY_READS });
          expect(yield* call()).toEqual(before);
          const stranger = { person: { id: "user-9", name: "Eve" } };
          expect((yield* call(controls[0], stranger)).status).toBe(404);
          const owner = { person: { id: "user-1", name: "Mina" } };
          for (const control of controls) expect((yield* call(control, owner)).status).toBe(200);
        }),
      );
    }),
  );
});

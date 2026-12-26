import { expect, it } from "@effect/vitest";
import type { BackgroundTask, Thread, WorkerJob } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  makeWorld,
  openOrchestrator,
  spawn,
  stopSilently,
  waitReal,
  waitStatus,
  withServer,
} from "../orchestration/test-harness.ts";
import { hasGit } from "../git/test-repo.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { IdleStopInboundLive } from "./idle-stop.ts";
import { EmbedInbound, type EmbedHandler } from "./inbound.ts";

const job = (state: WorkerJob["state"]): WorkerJob => ({
  id: "j-1",
  label: "tests",
  host: "w-1",
  startedAt: 1,
  state,
  tail: "",
});

it.effect.skipIf(!hasGit)("counts the threads something still runs for after their turn", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    yield* withServer(
      world,
      Effect.gen(function* () {
        const { session: orchestrator } = yield* openOrchestrator(world);
        const worker = yield* spawn(orchestrator, { feature: "msi" });
        yield* stopSilently(worker.session);
        yield* waitStatus(worker.thread.id, "idle");
        const handlers = new Map<string, EmbedHandler>();
        yield* Layer.build(
          IdleStopInboundLive.pipe(
            Layer.provide(
              Layer.succeed(EmbedInbound, {
                route: (_method, name, handler) =>
                  Effect.sync(() => void handlers.set(name, handler)),
                respond: () => Effect.succeed(undefined),
              }),
            ),
          ),
        );
        const asked = handlers.get("idle-stop")!({});
        const runtimes = yield* ThreadRuntimes;
        const holding = (state: WorkerJob["state"]) =>
          runtimes.updateThread(worker.thread.id, (thread) => ({ ...thread, jobs: [job(state)] }));

        expect((yield* asked).body).toEqual({ compacting: 0, working: 0 });
        yield* holding("running");
        expect((yield* asked).body).toEqual({ compacting: 0, working: 1 });
        yield* holding("exited");
        expect((yield* asked).body).toEqual({ compacting: 0, working: 0 });

        const background = (tasks: ReadonlyArray<BackgroundTask>, working: number) =>
          worker.session.emit({ type: "backgroundTasks", tasks }).pipe(
            Effect.andThen(
              waitReal(
                `${working} working`,
                Effect.map(asked, ({ body }) => (body as { working: number }).working === working),
              ),
            ),
          );
        yield* background(
          [{ taskId: "b-1", kind: "shell", description: "tests", startedAt: 1 }],
          1,
        );
        yield* background([], 0);

        const watching = (runWatches: NonNullable<Thread["runWatches"]>) =>
          runtimes.updateThread(worker.thread.id, (thread) => ({ ...thread, runWatches }));
        yield* watching([{ repo: "acme/shop", runId: 12, since: 1 }]);
        expect((yield* asked).body).toEqual({ compacting: 0, working: 1 });
        yield* watching([]);
        expect((yield* asked).body).toEqual({ compacting: 0, working: 0 });
      }),
    );
  }),
);

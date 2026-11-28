// Rebinding a thread to a new pull request keeps the watches it had on the last one.
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { hasGit } from "../git/test-repo.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import {
  atAutonomy,
  completeTurn,
  makeWorld,
  openOrchestrator,
  spawn,
  withServer,
} from "../orchestration/test-harness.ts";
import { AppToolRegistry } from "./registry.ts";

describe("rebinding a pull request", () => {
  it.effect.skipIf(!hasGit)("carries the CI and review monitors to the new PR", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const runtimes = yield* ThreadRuntimes;
          const registry = yield* AppToolRegistry;
          const { session, thread } = yield* openOrchestrator(world);
          const worker = yield* spawn(session, { feature: "rebind" });
          yield* completeTurn(worker.session);
          yield* atAutonomy(thread, "full");
          // One branch, a PR after the one before it merged, as a worker's recorded branch goes.
          const branch = worker.thread.checkout.branch!;
          for (const number of [12, 13, 14]) world.prHeads.set(number, { headRefName: branch });
          const tool = (name: string) =>
            registry
              .forTransport(worker.thread.id, "worker")
              .find((t) => t.descriptor.name === name)!;
          const watched = { monitor: true, reviewMonitor: true };
          yield* runtimes.updateThread(worker.thread.id, (t) => ({
            ...t,
            boundPr: { repo: "acme/app", number: 12, ...watched },
          }));

          yield* tool("pr_bind").run({ repo: "acme/app", number: 13 });
          expect((yield* store.getThread(worker.thread.id)).boundPr).toMatchObject({
            number: 13,
            ...watched,
          });

          yield* tool("merge_when_ready").run({ pr: 14 });
          expect((yield* store.getThread(worker.thread.id)).boundPr).toMatchObject({
            number: 14,
            ...watched,
            mergeWhenReady: { allowedBy: "autonomy" },
          });
        }),
      );
    }).pipe(Effect.scoped),
  );
});

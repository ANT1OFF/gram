// merge_when_ready on a worker whose feature the user paused waits, as for a paused workspace.
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { hasGit } from "../git/test-repo.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import {
  atAutonomy,
  makeWorld,
  openOrchestrator,
  publishGit,
  settle,
  spawn,
  stopSilently,
  waitReal,
  withServer,
} from "../orchestration/test-harness.ts";
import { Orchestration } from "../orchestration/service.ts";
import { AppToolRegistry } from "./registry.ts";
import { armedWorkerBadge, sentTo } from "./pr-tools-kit.ts";

describe("merge_when_ready under a feature pause", () => {
  it.effect.skipIf(!hasGit)("holds the armed merge, then merges once the feature resumes", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const registry = yield* AppToolRegistry;
          const orchestration = yield* Orchestration;
          const { session, thread, workspaceId } = yield* openOrchestrator(world);
          const worker = yield* spawn(session, { feature: "voice-desktop" });
          yield* stopSilently(worker.session);
          yield* atAutonomy(thread, "full");
          world.prHeads.set(12, { headRefName: worker.thread.checkout.branch! });
          const tool = (name: string) =>
            registry
              .forTransport(worker.thread.id, "worker")
              .find((t) => t.descriptor.name === name)!;
          yield* tool("pr_bind").run({ repo: "acme/app", number: 12 });
          const publish = (approved: boolean) =>
            store
              .getThread(worker.thread.id)
              .pipe(
                Effect.flatMap((t) => publishGit(world, t, { pr: armedWorkerBadge(approved) })),
              );
          yield* publish(false);
          yield* tool("merge_when_ready").run({});
          const intent = store
            .getThread(worker.thread.id)
            .pipe(Effect.map((t) => t.boundPr?.mergeWhenReady));
          const merges = () => world.ghCalls.filter((c) => c[2] === "merge");
          yield* orchestration.setFeaturePaused(workspaceId, "voice-desktop", true);
          yield* publish(true);
          yield* settle;
          expect(yield* intent).toBeDefined();
          expect(merges()).toEqual([]);
          const fake = yield* FakeAgentControl;
          expect(sentTo(fake, worker.thread.id).some((t) => t.includes("was dropped"))).toBe(false);
          yield* orchestration.setFeaturePaused(workspaceId, "voice-desktop", false);
          yield* waitReal(
            "the merge",
            Effect.sync(() => merges().length === 1),
          );
        }),
      );
    }).pipe(Effect.scoped),
  );
});

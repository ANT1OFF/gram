// set_auto_merge never merges past what merge_when_ready waits on: its intent (holds, `after`,
// checks) and the dependencies the PR must merge after.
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

describe("set_auto_merge and merge_when_ready's gates", () => {
  for (const gate of ["worker hold and after", "unmerged dependency"] as const) {
    it.effect.skipIf(!hasGit)(`refuses a newly own off-branch PR with a ${gate}`, () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const runtimes = yield* ThreadRuntimes;
            const registry = yield* AppToolRegistry;
            const { session, thread } = yield* openOrchestrator(world);
            const worker = yield* spawn(session, { feature: "gated" });
            yield* completeTurn(worker.session);
            yield* atAutonomy(thread, "full", { mergeReviewPolicy: "bot" });
            // Its own login's PR from a branch no worktree of it holds: full auto covers it.
            world.prHeads.set(12, { headRefName: "feat/off-branch" });
            world.prHeads.set(30, { headRefName: "feat/prerequisite" });
            yield* runtimes.updateThread(worker.thread.id, (t) => ({
              ...t,
              boundPr: {
                repo: "acme/app",
                number: 12,
                monitor: false,
                ...(gate === "worker hold and after"
                  ? {
                      mergeWhenReady: {
                        method: "squash" as const,
                        allowedBy: "autonomy" as const,
                        hold: "independent review",
                        heldBy: "thread" as const,
                        after: [{ repo: "acme/app", number: 30 }],
                        setAt: 0,
                      },
                    }
                  : {
                      dependsOn: [
                        { repo: "acme/app", number: 30, setBy: "thread" as const, setAt: 0 },
                      ],
                    }),
              },
            }));
            const tool = registry
              .forTransport(worker.thread.id, "worker")
              .find((t) => t.descriptor.name === "set_auto_merge")!;
            const refused = yield* tool.run({}).pipe(Effect.flip);
            expect(refused.message).toContain(
              gate === "worker hold and after"
                ? "merge_when_ready is armed on acme/app#12"
                : "acme/app#12 depends on acme/app#30 merging first",
            );
            expect(yield* store.listRequests(worker.thread.id)).toEqual([]);
            expect(world.ghCalls.filter((c) => c[2] === "merge")).toEqual([]);
            // Turning auto-merge off is never gated.
            yield* tool.run({ enabled: false });
          }),
        );
      }).pipe(Effect.scoped),
    );
  }
});

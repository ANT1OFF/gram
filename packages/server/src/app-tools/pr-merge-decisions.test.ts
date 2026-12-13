// Every merge decision `merge_when_ready` and `set_auto_merge` accept is kept on its pull request,
// beside the thread and past it: a stop from a thread that never bound the PR, many earlier
// decisions, a restart and a failed call to GitHub. A refused call keeps nothing. Invented
// repository and fake gh: no GitHub, CLI account or real merge.
import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { hasGit } from "../git/test-repo.ts";
import {
  atAutonomy,
  completeTurn,
  makeWorld,
  openOrchestrator,
  spawn,
  waitReal,
  withServer,
  type World,
} from "../orchestration/test-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { AppToolRegistry } from "./registry.ts";

const pr = { repo: "acme/app", number: 12 };

/** A workspace at `full` with a worker bound to acme/app#12, its own login's PR, and an unbound sibling. */
const workers = (world: World) =>
  Effect.gen(function* () {
    const registry = yield* AppToolRegistry;
    const { session, thread } = yield* openOrchestrator(world);
    const worker = yield* spawn(session, { feature: "owner" });
    const sibling = yield* spawn(session, { feature: "bystander" });
    yield* completeTurn(worker.session);
    yield* completeTurn(sibling.session);
    yield* atAutonomy(thread, "full", { mergeReviewPolicy: "bot" });
    world.prHeads.set(12, { headRefName: "feat/off-branch" });
    const run = (id: ThreadId, name: string, args: Record<string, unknown>) =>
      registry
        .forTransport(id, id === thread.id ? "orchestrator" : "worker")
        .find((t) => t.descriptor.name === name)!
        .run(args);
    yield* run(worker.thread.id, "pr_bind", pr);
    return { orchestrator: thread, worker: worker.thread, sibling: sibling.thread, run };
  });

const decisionOf = ThreadStore.pipe(Effect.flatMap((store) => store.prMergeDecision(pr)));

describe("merge_when_ready's decisions", () => {
  it.effect.skipIf(!hasGit)("a hold, an arm and a stop each stay on the PR, past a restart", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      let workerId: ThreadId | undefined;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { worker, run } = yield* workers(world);
          workerId = worker.id;
          const decided = { actor: worker.id, owner: worker.id };
          yield* run(worker.id, "merge_when_ready", { hold: "independent review" });
          expect(yield* decisionOf).toMatchObject({ kind: "held", ...decided });
          yield* run(worker.id, "merge_when_ready", { release: true });
          expect(yield* decisionOf).toMatchObject({ kind: "armed", ...decided });
          yield* run(worker.id, "merge_when_ready", { enabled: false });
          expect(yield* decisionOf).toMatchObject({ kind: "stopped", ...decided });
        }),
      );
      yield* withServer(
        world,
        Effect.gen(function* () {
          expect(yield* decisionOf).toMatchObject({ kind: "stopped", actor: workerId });
        }),
      );
    }).pipe(Effect.scoped),
  );

  for (const earlier of [0, 100])
    it.effect.skipIf(!hasGit)(
      `a stop from a thread that never bound the PR is kept after ${earlier} other decisions`,
      () =>
        Effect.gen(function* () {
          const world = yield* makeWorld;
          let siblingId: ThreadId | undefined;
          yield* withServer(
            world,
            Effect.gen(function* () {
              const store = yield* ThreadStore;
              const { sibling, run } = yield* workers(world);
              siblingId = sibling.id;
              for (let number = 1; number <= earlier; number++)
                yield* store.recordPrMergeDecision({
                  repo: "acme/other",
                  number,
                  kind: "armed",
                  actor: sibling.id,
                });
              const before = yield* store.getThread(sibling.id);
              yield* run(sibling.id, "merge_when_ready", { pr: "acme/app#12", enabled: false });
              const after = yield* store.getThread(sibling.id);
              expect(after.boundPr).toEqual(before.boundPr);
              expect(after.extraPrs).toEqual(before.extraPrs);
              expect(yield* store.listRequests(sibling.id)).toEqual([]);
            }),
          );
          yield* withServer(
            world,
            Effect.gen(function* () {
              const store = yield* ThreadStore;
              expect(yield* decisionOf).toMatchObject({
                kind: "stopped",
                actor: siblingId,
                owner: siblingId,
              });
              const oldest = yield* store.prMergeDecision({ repo: "acme/other", number: 1 });
              expect(oldest === undefined).toBe(earlier === 0);
            }),
          );
        }).pipe(Effect.scoped),
    );

  it.effect.skipIf(!hasGit)(
    "a worker's card over its orchestrator's hold: declined is kept, an approved refusal keeps nothing",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const runtimes = yield* ThreadRuntimes;
            const { orchestrator, worker, run } = yield* workers(world);
            yield* run(orchestrator.id, "merge_when_ready", {
              threadId: worker.id,
              hold: "waits on independent review",
            });
            expect(yield* decisionOf).toMatchObject({
              kind: "held",
              actor: orchestrator.id,
              owner: worker.id,
            });
            for (const decision of ["deny", "allow"] as const) {
              const call = yield* Effect.forkScoped(
                Effect.exit(run(worker.id, "merge_when_ready", { release: true })),
              );
              const card = yield* waitReal(
                "the worker's card",
                store.listRequests(worker.id).pipe(Effect.map(([r]) => r)),
              );
              yield* runtimes.respond(worker.id, card.id, {
                kind: "approval",
                decision,
                scope: "once",
              });
              expect((yield* Fiber.join(call))._tag).toBe("Failure");
              // Approved, the write itself refuses: the hold is the orchestrator's to lift.
              expect(yield* decisionOf).toMatchObject({ kind: "declined", actor: "user" });
            }
            expect((yield* store.getThread(worker.id)).boundPr?.mergeWhenReady?.hold).toBe(
              "waits on independent review",
            );
          }),
        );
      }).pipe(Effect.scoped),
  );
});

describe("set_auto_merge's decisions", () => {
  it.effect.skipIf(!hasGit)("are kept before GitHub is called, even when that call fails", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { worker, run } = yield* workers(world);
          yield* run(worker.id, "set_auto_merge", {});
          expect(world.autoMerges.has("acme/app#12")).toBe(true);
          expect(yield* decisionOf).toMatchObject({
            kind: "armed",
            actor: worker.id,
            owner: worker.id,
          });
          world.autoMergeStuck = true;
          yield* run(worker.id, "set_auto_merge", { enabled: false }).pipe(Effect.flip);
          expect(yield* decisionOf).toMatchObject({ kind: "stopped", actor: worker.id });
        }),
      );
    }).pipe(Effect.scoped),
  );
});

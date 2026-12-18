// Every merge decision `merge_when_ready` and `set_auto_merge` accept is kept on its pull request,
// beside the thread and past it: a stop from a thread that never bound the PR, many earlier
// decisions, a restart and a failed call to GitHub. A refused call keeps nothing. Invented
// repository and fake gh: no GitHub, CLI account or real merge.
import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { DatabaseSync } from "node:sqlite";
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
const workers = (world: World, autonomy: "full" | "supervised" = "full") =>
  Effect.gen(function* () {
    const registry = yield* AppToolRegistry;
    const { session, thread } = yield* openOrchestrator(world);
    const worker = yield* spawn(session, { feature: "owner" });
    const sibling = yield* spawn(session, { feature: "bystander" });
    yield* completeTurn(worker.session);
    yield* completeTurn(sibling.session);
    yield* atAutonomy(thread, autonomy, { mergeReviewPolicy: "bot" });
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
              const row = yield* decisionOf;
              expect(row).toMatchObject({ kind: "stopped", actor: siblingId });
              // The sibling never bound it, so it isn't the PR's owner.
              expect(row?.owner).toBeUndefined();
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

/** Runs `statement` on the world's database beside the server, as another process would. */
const onDatabase = (world: World, statement: string) => {
  const db = new DatabaseSync(`${world.dir}/gram.db`);
  try {
    db.exec(statement);
  } finally {
    db.close();
  }
};

/** Makes every write of a merge decision fail from here on, as a busy or full database would. */
const refuseDecisionWrites = (world: World) =>
  onDatabase(
    world,
    `CREATE TRIGGER refuse BEFORE INSERT ON pr_merge_decisions
      BEGIN SELECT RAISE(ABORT, 'invented failure'); END`,
  );

/** Makes every write of thread `id` fail too, until `allowThreadWrites`: a second failure. */
const refuseThreadWrites = (world: World, id: ThreadId) =>
  onDatabase(
    world,
    `CREATE TRIGGER refuse_thread BEFORE UPDATE ON threads WHEN old.id = '${id}'
      BEGIN SELECT RAISE(ABORT, 'second failure'); END`,
  );

const allowThreadWrites = (world: World) => onDatabase(world, "DROP TRIGGER refuse_thread");

const AUTO = "acme/app#12";

/** Keeps the decision on acme/app#12 as each `gh pr merge` starts, before GitHub is asked. */
const decisionsAtDispatch = (world: World) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const seen: Array<string | undefined> = [];
    world.mergeLaunch = store.prMergeDecision(pr).pipe(
      Effect.map((row) => void seen.push(row?.kind)),
      Effect.orDie,
    );
    return seen;
  });

describe("set_auto_merge's decisions", () => {
  it.effect.skipIf(!hasGit)("are kept before GitHub is called, even when that call fails", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { worker, run } = yield* workers(world);
          const seen = yield* decisionsAtDispatch(world);
          yield* run(worker.id, "set_auto_merge", {});
          expect(world.autoMerges.has("acme/app#12")).toBe(true);
          expect(seen).toEqual(["armed"]);
          expect(yield* decisionOf).toMatchObject({
            kind: "armed",
            actor: worker.id,
            owner: worker.id,
          });
          world.autoMergeStuck = true;
          yield* run(worker.id, "set_auto_merge", { enabled: false }).pipe(Effect.flip);
          expect(seen).toEqual(["armed", "stopped"]);
          expect(yield* decisionOf).toMatchObject({ kind: "stopped", actor: worker.id });
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.effect.skipIf(!hasGit)(
    "turning it off while a merge of it is launched says that may land",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const { worker, run } = yield* workers(world);
            yield* run(worker.id, "set_auto_merge", {});
            yield* store.putMergeFence({
              key: "acme/app#main",
              moved: [],
              pending: { pr, threadId: worker.id, head: "h", at: 1 },
            });
            const off = yield* run(worker.id, "set_auto_merge", { enabled: false });
            expect(off).toMatchObject({ autoMerge: false });
            expect(JSON.stringify(off)).toContain("acme/app#12 had already been launched");
            expect(yield* decisionOf).toMatchObject({ kind: "stopped", actor: worker.id });
          }),
        );
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(!hasGit)("a person declining its card is declined, and nothing merges", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const runtimes = yield* ThreadRuntimes;
          const { worker, run } = yield* workers(world, "supervised");
          const call = yield* Effect.forkScoped(Effect.exit(run(worker.id, "set_auto_merge", {})));
          const card = yield* waitReal(
            "the set_auto_merge card",
            store.listRequests(worker.id).pipe(Effect.map(([r]) => r)),
          );
          yield* runtimes.respond(worker.id, card.id, {
            kind: "approval",
            decision: "deny",
            scope: "once",
          });
          expect((yield* Fiber.join(call))._tag).toBe("Failure");
          expect(yield* decisionOf).toMatchObject({
            kind: "declined",
            actor: "user",
            owner: worker.id,
          });
          expect(world.ghCalls.filter((c) => c[2] === "merge")).toEqual([]);
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.effect.skipIf(!hasGit)(
    "an unrecordable arm isn't sent; an unrecordable stop is, and says it wasn't recorded",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { worker, run } = yield* workers(world);
            yield* run(worker.id, "set_auto_merge", {});
            expect(world.autoMerges.has("acme/app#12")).toBe(true);
            world.autoMerges.delete("acme/app#12");
            refuseDecisionWrites(world);
            const calls = world.ghCalls.length;
            const arm = yield* run(worker.id, "set_auto_merge", {}).pipe(Effect.flip);
            expect(arm.message).toContain("Nothing was done");
            expect(arm.message).toContain("invented failure");
            expect(world.ghCalls.slice(calls).filter((c) => c[2] === "merge")).toEqual([]);
            expect(world.autoMerges.has("acme/app#12")).toBe(false);
            world.autoMerges.set("acme/app#12", { base: "main", method: "squash", head: "" });
            const stop = yield* run(worker.id, "set_auto_merge", { enabled: false }).pipe(
              Effect.flip,
            );
            expect(stop.message).toContain("Turning auto-merge off took effect");
            expect(stop.message).toContain("invented failure");
            expect(world.autoMerges.has("acme/app#12")).toBe(false);
            expect(yield* decisionOf).toMatchObject({ kind: "armed" });
            // GitHub failing too: its failure and the unwritten record both reach the caller.
            world.autoMerges.set(AUTO, { base: "main", method: "squash", head: "" });
            world.autoMergeStuck = true;
            const both = yield* run(worker.id, "set_auto_merge", { enabled: false }).pipe(
              Effect.flip,
            );
            expect(both.message).toContain("HTTP 502");
            expect(both.message).toContain("invented failure");
            expect(both.message).not.toContain("took effect");
          }),
        );
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(!hasGit)(
    "autonomy revoked after the gate and before its last check: refused, nothing recorded",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const registry = yield* AppToolRegistry;
            const { orchestrator, worker } = yield* workers(world);
            const definition = registry.definitions.find(
              (t) => t.descriptor.name === "set_auto_merge",
            )!;
            const target = yield* definition.resolve!(worker.id, {});
            expect(yield* definition.delegatedAtFullAutonomy!(worker.id, {}, target)).toBe(true);
            yield* atAutonomy(orchestrator, "publish", { mergeReviewPolicy: "bot" });
            const refused = yield* definition
              .handle(worker.id, target, { carded: false })
              .pipe(Effect.flip);
            expect(refused.message).toContain("autonomy changed");
            expect(yield* decisionOf).toBeUndefined();
            expect(world.ghCalls.filter((c) => c[2] === "merge")).toEqual([]);
          }),
        );
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(!hasGit)("a person refusing to turn it off never replaces the stop", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const runtimes = yield* ThreadRuntimes;
          const { worker, run } = yield* workers(world, "supervised");
          yield* store.recordPrMergeDecision({ ...pr, kind: "stopped", actor: "user" });
          const call = yield* Effect.forkScoped(
            Effect.exit(run(worker.id, "set_auto_merge", { enabled: false })),
          );
          const card = yield* waitReal(
            "the set_auto_merge card",
            store.listRequests(worker.id).pipe(Effect.map(([r]) => r)),
          );
          yield* runtimes.respond(worker.id, card.id, {
            kind: "approval",
            decision: "deny",
            scope: "once",
          });
          expect((yield* Fiber.join(call))._tag).toBe("Failure");
          expect(yield* decisionOf).toMatchObject({ kind: "stopped", actor: "user" });
        }),
      );
    }).pipe(Effect.scoped),
  );
});

describe("merge_when_ready with a decision it can't record", () => {
  it.effect.skipIf(!hasGit)(
    "doesn't arm, but still stops and holds, saying it wasn't recorded",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const { worker, run } = yield* workers(world);
            const intent = store
              .getThread(worker.id)
              .pipe(Effect.map((t) => t.boundPr?.mergeWhenReady));
            refuseDecisionWrites(world);
            const arm = yield* run(worker.id, "merge_when_ready", {}).pipe(Effect.flip);
            expect(arm.message).toContain("invented failure");
            expect(yield* intent).toBeUndefined();
            yield* store.updateThread(worker.id, (t) => ({
              ...t,
              boundPr: {
                ...t.boundPr!,
                mergeWhenReady: { method: "squash", allowedBy: "autonomy", setAt: 1 },
              },
            }));
            const hold = yield* run(worker.id, "merge_when_ready", { hold: "review" }).pipe(
              Effect.flip,
            );
            expect(hold.message).toContain("The hold took effect");
            expect((yield* intent)?.hold).toBe("review");
            const stop = yield* run(worker.id, "merge_when_ready", { enabled: false }).pipe(
              Effect.flip,
            );
            expect(stop.message).toContain("The stop took effect");
            expect(yield* intent).toBeUndefined();
            expect(yield* decisionOf).toBeUndefined();
          }),
        );
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(!hasGit)(
    "a method change under a hold still re-enforces the hold on GitHub when unrecorded",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const { worker, run } = yield* workers(world);
            yield* run(worker.id, "merge_when_ready", { hold: "review" });
            // GitHub's auto-merge came back on, as after a failed enforcement.
            world.autoMerges.set(AUTO, { base: "main", method: "squash", head: "" });
            refuseDecisionWrites(world);
            const change = yield* run(worker.id, "merge_when_ready", { method: "rebase" }).pipe(
              Effect.flip,
            );
            expect(change.message).toContain("The hold took effect");
            expect(change.message).toContain("invented failure");
            const intent = (yield* store.getThread(worker.id)).boundPr?.mergeWhenReady;
            expect(intent).toMatchObject({ method: "rebase", hold: "review" });
            expect(world.autoMerges.has(AUTO)).toBe(false);
            expect(yield* decisionOf).toMatchObject({ kind: "held" });
          }),
        );
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(!hasGit)(
    "a hold cleared between the two writes turns the retry into an arm, which isn't done",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const { worker, run } = yield* workers(world);
            yield* run(worker.id, "merge_when_ready", { hold: "review" });
            refuseDecisionWrites(world);
            const original = store.updateThreadDeciding;
            let writes = 0;
            store.updateThreadDeciding = (...args: Parameters<typeof original>) =>
              args[0] === worker.id && ++writes === 2
                ? store
                    .updateThread(worker.id, (t) => {
                      const {
                        hold: _,
                        heldBy: __,
                        heldAt: ___,
                        ...rest
                      } = t.boundPr!.mergeWhenReady!;
                      return { ...t, boundPr: { ...t.boundPr!, mergeWhenReady: rest } };
                    })
                    .pipe(Effect.andThen(original(...args)))
                : original(...args);
            const change = yield* run(worker.id, "merge_when_ready", { method: "rebase" }).pipe(
              Effect.flip,
              Effect.ensuring(Effect.sync(() => (store.updateThreadDeciding = original))),
            );
            expect(writes).toBe(2);
            expect(change.message).toContain("Nothing was done");
            expect(change.message).toContain("invented failure");
            const intent = (yield* store.getThread(worker.id)).boundPr?.mergeWhenReady;
            expect(intent?.method).toBe("squash");
            expect(intent?.hold).toBeUndefined();
          }),
        );
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(!hasGit)(
    "a hold neither written nor recorded still turns GitHub's auto-merge off, and says both",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const { worker, run } = yield* workers(world);
            yield* run(worker.id, "merge_when_ready", {});
            world.autoMerges.set(AUTO, { base: "main", method: "squash", head: "" });
            refuseDecisionWrites(world);
            refuseThreadWrites(world, worker.id);
            const hold = yield* run(worker.id, "merge_when_ready", { hold: "review" }).pipe(
              Effect.flip,
              Effect.ensuring(Effect.sync(() => allowThreadWrites(world))),
            );
            expect(hold.message).toContain("The hold wasn't saved");
            expect(hold.message).toContain("invented failure");
            expect(hold.message).toContain("second failure");
            expect(hold.message).toContain("is off");
            expect(world.autoMerges.has(AUTO)).toBe(false);
            expect(
              (yield* store.getThread(worker.id)).boundPr?.mergeWhenReady?.hold,
            ).toBeUndefined();
            expect(yield* decisionOf).toMatchObject({ kind: "armed" });
          }),
        );
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(!hasGit)(
    "a method change under a hold whose writes are both busy still turns GitHub's auto-merge off",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const { worker, run } = yield* workers(world);
            yield* run(worker.id, "merge_when_ready", { hold: "review" });
            world.autoMerges.set(AUTO, { base: "main", method: "squash", head: "" });
            // Another connection holds the write lock past both writes' busy timeouts, so the edit
            // never runs: the veto comes from the hold the thread already had.
            const lock = new DatabaseSync(`${world.dir}/gram.db`);
            lock.exec("PRAGMA busy_timeout = 0");
            lock.exec("BEGIN IMMEDIATE");
            const change = yield* run(worker.id, "merge_when_ready", { method: "rebase" }).pipe(
              Effect.flip,
              Effect.ensuring(
                Effect.sync(() => {
                  lock.exec("ROLLBACK");
                  lock.close();
                }),
              ),
            );
            expect(change.message).toContain("The hold wasn't saved");
            expect(change.message).toContain("is off");
            expect(world.autoMerges.has(AUTO)).toBe(false);
            const intent = (yield* store.getThread(worker.id)).boundPr?.mergeWhenReady;
            expect(intent).toMatchObject({ method: "squash", hold: "review" });
          }),
        );
      }).pipe(Effect.scoped),
    { timeout: 60_000 },
  );
});

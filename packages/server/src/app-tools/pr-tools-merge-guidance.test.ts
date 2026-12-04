// merge_when_ready at full autonomy: what the agent can fix itself is refused to it with the fix,
// never put to the user; dropping an intent and a merged PR need neither ownership nor a card.
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { hasGit, run } from "../git/test-repo.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import {
  atAutonomy,
  completeTurn,
  makeWorld,
  openOrchestrator,
  publishGit,
  settle,
  spawn,
  waitReal,
  withServer,
  type World,
} from "../orchestration/test-harness.ts";
import { armedWorkerBadge, badge } from "./pr-tools-kit.ts";
import { AppToolRegistry } from "./registry.ts";

/** A worker of `world`, its own PR 12 bound, at full autonomy. */
const boundWorker = (world: World) =>
  Effect.gen(function* () {
    const registry = yield* AppToolRegistry;
    const { session, thread } = yield* openOrchestrator(world);
    const worker = yield* spawn(session, { feature: "hosted" });
    yield* completeTurn(worker.session);
    yield* atAutonomy(thread, "full");
    world.prHeads.set(12, { headRefName: worker.thread.checkout.branch! });
    const tools = registry.forTransport(worker.thread.id, "worker");
    const bind = tools
      .find((t) => t.descriptor.name === "pr_bind")!
      .run({ repo: "acme/app", number: 12 });
    const merge = tools.find((t) => t.descriptor.name === "merge_when_ready")!;
    return { worker, bind, merge };
  });

/** The deploy PR a release script opened from a scratch worktree it then removed. */
const DEPLOY = "release/prod-6d5d5050";

describe("merge_when_ready guidance at full autonomy", () => {
  it.effect.skipIf(!hasGit)(
    "checking out a sibling's bound PR's branch doesn't make it the worker's own",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const runtimes = yield* ThreadRuntimes;
            const registry = yield* AppToolRegistry;
            const { session, thread } = yield* openOrchestrator(world);
            const worker = yield* spawn(session, { feature: "taker" });
            const sibling = yield* spawn(session, { feature: "owner" });
            yield* completeTurn(worker.session);
            yield* completeTurn(sibling.session);
            yield* atAutonomy(thread, "full");
            const theirs = sibling.thread.checkout.branch!;
            world.prHeads.set(30, { headRefName: theirs });
            // The sibling's PR, its branch since left in the sibling's worktree.
            yield* runtimes.updateThread(sibling.thread.id, (t) => ({
              ...t,
              boundPr: { repo: "acme/app", number: 30, monitor: false },
            }));
            run(sibling.thread.checkout.path, "switch", "-q", "--detach");
            run(worker.thread.checkout.path, "switch", "-q", theirs);
            const merge = registry
              .forTransport(worker.thread.id, "worker")
              .find((t) => t.descriptor.name === "merge_when_ready")!;
            expect(yield* merge.delegatedAtFullAutonomy!({ pr: 30 })).toBe(false);
            const refused = yield* merge.run({ pr: 30 }).pipe(Effect.flip);
            expect(refused.message).toContain("another thread has it as its pull request");
            expect(refused.message).toContain(
              "Ask your orchestrator to merge it on the thread that holds this PR",
            );
            expect(yield* store.listRequests(worker.thread.id)).toEqual([]);
            expect(world.ghCalls.filter((c) => c[2] === "merge")).toEqual([]);
          }),
        );
      }).pipe(Effect.scoped),
  );

  for (const state of ["MERGED", "CLOSED"] as const) {
    it.effect.skipIf(!hasGit)(
      `set_auto_merge refuses an unbound ${state.toLowerCase()} PR without a card`,
      () =>
        Effect.gen(function* () {
          const world = yield* makeWorld;
          yield* withServer(
            world,
            Effect.gen(function* () {
              const store = yield* ThreadStore;
              const registry = yield* AppToolRegistry;
              const { session, thread } = yield* openOrchestrator(world);
              const worker = yield* spawn(session, { feature: "ended-unbound" });
              yield* completeTurn(worker.session);
              yield* atAutonomy(thread, "full", { mergeReviewPolicy: "bot" });
              world.prHeads.set(21, { headRefName: worker.thread.checkout.branch!, state });
              yield* publishGit(world, worker.thread, {
                pr: badge({ number: 21, url: "https://github.com/acme/app/pull/21", state }),
              });
              const tool = registry
                .forTransport(worker.thread.id, "worker")
                .find((t) => t.descriptor.name === "set_auto_merge")!;
              const refused = yield* tool.run({ number: 21 }).pipe(Effect.flip);
              expect(refused.message).toBe(
                `acme/app#21 is ${state.toLowerCase()}, so there is nothing to merge; check it with pr_status. Nobody was asked.`,
              );
              expect(yield* store.listRequests(worker.thread.id)).toEqual([]);
              expect(world.ghCalls.filter((c) => c[2] === "merge")).toEqual([]);
            }),
          );
        }).pipe(Effect.scoped),
    );
  }

  for (const when of ["before the launch", "during the fresh read"] as const) {
    it.effect.skipIf(!hasGit)(`a sibling binding the armed PR ${when} stops its merge`, () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const runtimes = yield* ThreadRuntimes;
            const registry = yield* AppToolRegistry;
            const { session, thread } = yield* openOrchestrator(world);
            const worker = yield* spawn(session, { feature: "armed" });
            const sibling = yield* spawn(session, { feature: "claimant" });
            yield* completeTurn(worker.session);
            yield* completeTurn(sibling.session);
            yield* atAutonomy(thread, "full");
            world.prHeads.set(12, { headRefName: worker.thread.checkout.branch! });
            const tools = registry.forTransport(worker.thread.id, "worker");
            yield* tools
              .find((t) => t.descriptor.name === "pr_bind")!
              .run({
                repo: "acme/app",
                number: 12,
              });
            const publish = (approved: boolean) =>
              store
                .getThread(worker.thread.id)
                .pipe(
                  Effect.flatMap((t) => publishGit(world, t, { pr: armedWorkerBadge(approved) })),
                );
            yield* publish(false);
            yield* tools.find((t) => t.descriptor.name === "merge_when_ready")!.run({});
            expect(
              (yield* store.getThread(worker.thread.id)).boundPr?.mergeWhenReady,
            ).toMatchObject({ allowedBy: "autonomy" });
            const claim = runtimes
              .updateThread(sibling.thread.id, (t) => ({
                ...t,
                boundPr: { repo: "acme/app", number: 12, monitor: false },
              }))
              .pipe(Effect.asVoid, Effect.orDie);
            let claimed = false;
            if (when === "before the launch") {
              yield* claim;
              claimed = true;
            } else
              world.freshPrRead = Effect.suspend(() => {
                world.freshPrRead = undefined;
                return claim.pipe(Effect.tap(() => Effect.sync(() => void (claimed = true))));
              });
            yield* publish(true);
            yield* waitReal(
              "the claim",
              Effect.sync(() => claimed || undefined),
            );
            yield* settle;
            expect(world.ghCalls.filter((c) => c[2] === "merge")).toEqual([]);
          }),
        );
      }).pipe(Effect.scoped),
    );
  }

  /**
   * A worker's own PR, its branch held in the worktree Gram gave it, where only the origin its
   * checkout names (`origin`) and the host its PR is on (`prHost`) vary.
   */
  const HOSTS = [
    {
      label: "a lookalike host",
      origin: "https://github.com.evil.example/acme/app.git",
      owned: false,
    },
    {
      label: "a hyphenated lookalike",
      origin: "https://github-com.example/acme/app.git",
      owned: false,
    },
    { label: "an scp lookalike", origin: "git@github.com.evil.example:acme/app.git", owned: false },
    {
      label: "an Enterprise origin for a GitHub PR",
      origin: "https://ghe.example.test/acme/app.git",
      owned: false,
    },
    {
      label: "a GitHub origin for an Enterprise PR",
      origin: "https://github.com/acme/app.git",
      prHost: "ghe.example.test",
      owned: false,
    },
    {
      label: "a neighbouring Enterprise host",
      origin: "https://other-ghe.example.test/acme/app.git",
      prHost: "ghe.example.test",
      owned: false,
    },
    { label: "GitHub's www alias", origin: "https://www.github.com/acme/app", owned: true },
    {
      label: "GitHub's ssh alias",
      origin: "ssh://git@ssh.github.com:443/acme/app.git",
      owned: true,
    },
    {
      label: "the Enterprise PR's own host",
      origin: "git@ghe.example.test:acme/app.git",
      prHost: "ghe.example.test",
      owned: true,
    },
  ] as const;

  // The origin is the one Gram recorded as it made the worker's worktree, so each is its own world.
  for (const each of HOSTS.filter((one) => !one.owned)) {
    it.effect.skipIf(!hasGit)(
      `refuses to arm a worker's own PR from ${each.label}, another host than the PR's`,
      () =>
        Effect.gen(function* () {
          const world = yield* makeWorld;
          world.origin = each.origin;
          world.prHost = "prHost" in each ? each.prHost : undefined;
          yield* withServer(
            world,
            Effect.gen(function* () {
              const store = yield* ThreadStore;
              const { worker, bind, merge } = yield* boundWorker(world);
              yield* bind;
              expect(yield* merge.delegatedAtFullAutonomy!({})).toBe(false);
              const refused = yield* merge.run({}).pipe(Effect.flip);
              expect(refused.message).toContain(
                "it is in another repository than the workspace project's",
              );
              expect(yield* store.listRequests(worker.thread.id)).toEqual([]);
              expect(world.ghCalls.filter((c) => c[2] === "merge")).toEqual([]);
            }),
          );
        }).pipe(Effect.scoped),
    );
  }

  for (const each of HOSTS.filter((one) => one.owned)) {
    it.effect.skipIf(!hasGit)(`arms a worker's own PR from ${each.label}`, () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        world.origin = each.origin;
        world.prHost = "prHost" in each ? each.prHost : undefined;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const { worker, bind, merge } = yield* boundWorker(world);
            yield* bind;
            expect(yield* merge.delegatedAtFullAutonomy!({})).toBe(true);
            yield* merge.run({});
            expect(
              (yield* store.getThread(worker.thread.id)).boundPr?.mergeWhenReady,
            ).toMatchObject({ allowedBy: "autonomy" });
            expect(yield* store.listRequests(worker.thread.id)).toEqual([]);
          }),
        );
      }).pipe(Effect.scoped),
    );
  }

  /**
   * An armed merge of a worker's own PR whose checkout's origin the worker rewrites to `to` before
   * its launch looks again, or during GitHub's fresh read; `prHost` is where the PR is. Ownership
   * goes by the origin Gram recorded as it made the worktree (`from`), so none of it matters.
   */
  const SWITCHES = [
    {
      label: "a lookalike host",
      from: "https://github.com/acme/app.git",
      to: "https://github.com.evil.example/acme/app.git",
    },
    {
      label: "an Enterprise origin for a GitHub PR",
      from: "https://github.com/acme/app.git",
      to: "https://ghe.example.test/acme/app.git",
    },
    {
      label: "a GitHub origin for an Enterprise PR",
      from: "https://ghe.example.test/acme/app.git",
      to: "https://github.com/acme/app.git",
      prHost: "ghe.example.test",
    },
    {
      label: "another repository",
      from: "https://github.com/acme/app.git",
      to: "https://github.com/elsewhere/other.git",
    },
  ] as const;

  for (const each of SWITCHES)
    for (const when of ["before the launch", "during the fresh read"] as const) {
      it.effect.skipIf(!hasGit)(
        `an armed merge whose origin the worker rewrites to ${each.label} ${when} still merges`,
        () =>
          Effect.gen(function* () {
            const world = yield* makeWorld;
            world.origin = each.from;
            const prHost = "prHost" in each ? each.prHost : "github.com";
            world.prHost = prHost;
            yield* withServer(
              world,
              Effect.gen(function* () {
                const store = yield* ThreadStore;
                const registry = yield* AppToolRegistry;
                const { session, thread } = yield* openOrchestrator(world);
                const worker = yield* spawn(session, { feature: "switched" });
                yield* completeTurn(worker.session);
                yield* atAutonomy(thread, "full");
                world.prHeads.set(12, { headRefName: worker.thread.checkout.branch! });
                const tools = registry.forTransport(worker.thread.id, "worker");
                yield* tools
                  .find((t) => t.descriptor.name === "pr_bind")!
                  .run({ repo: "acme/app", number: 12 });
                const publish = (approved: boolean) =>
                  store.getThread(worker.thread.id).pipe(
                    Effect.flatMap((t) =>
                      publishGit(world, t, {
                        pr: {
                          ...armedWorkerBadge(approved),
                          url: `https://${prHost}/acme/app/pull/12`,
                        },
                      }),
                    ),
                  );
                yield* publish(false);
                yield* tools.find((t) => t.descriptor.name === "merge_when_ready")!.run({});
                expect(
                  (yield* store.getThread(worker.thread.id)).boundPr?.mergeWhenReady,
                ).toMatchObject({ allowedBy: "autonomy" });
                let switched = false;
                if (when === "before the launch") {
                  world.origin = each.to;
                  switched = true;
                } else
                  world.freshPrRead = Effect.sync(() => {
                    world.freshPrRead = undefined;
                    world.origin = each.to;
                    switched = true;
                  });
                yield* publish(true);
                yield* waitReal(
                  "the switch",
                  Effect.sync(() => switched || undefined),
                );
                yield* waitReal(
                  "the merge",
                  Effect.sync(
                    () => world.ghCalls.some((c) => c[2] === "merge" && c[3] === "12") || undefined,
                  ),
                );
                yield* settle;
                expect(world.ghCalls.filter((c) => c[2] === "merge")).toHaveLength(1);
              }),
            );
          }).pipe(Effect.scoped),
      );
    }

  it.effect.skipIf(!hasGit)("still asks below full autonomy", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const runtimes = yield* ThreadRuntimes;
          const registry = yield* AppToolRegistry;
          const { session, thread } = yield* openOrchestrator(world);
          const worker = yield* spawn(session, { feature: "release" });
          yield* completeTurn(worker.session);
          yield* atAutonomy(thread, "full");
          yield* store.updateWorkspace(thread.workspaceId!, (state) => ({
            ...state,
            charter: { ...state.charter, autonomy: "publish" as const },
          }));
          world.prHeads.set(21, { headRefName: DEPLOY });
          const merge = registry
            .forTransport(worker.thread.id, "worker")
            .find((t) => t.descriptor.name === "merge_when_ready")!;
          const call = yield* Effect.forkScoped(merge.run({ pr: 21 }).pipe(Effect.flip));
          const card = yield* waitReal(
            "the approval card",
            store.listRequests(worker.thread.id).pipe(Effect.map((all) => all[0])),
          );
          expect(card).toMatchObject({ displayName: "merge_when_ready" });
          yield* runtimes.respond(worker.thread.id, card.id, {
            kind: "approval",
            decision: "deny",
            scope: "once",
          });
          expect((yield* Fiber.join(call)).message).toContain("The user declined merge_when_ready");
        }),
      );
    }).pipe(Effect.scoped),
  );

  for (const state of ["MERGED", "CLOSED"] as const) {
    it.effect.skipIf(!hasGit)(`refuses arming a ${state.toLowerCase()} PR without a card`, () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const runtimes = yield* ThreadRuntimes;
            const registry = yield* AppToolRegistry;
            const { session, thread } = yield* openOrchestrator(world);
            const worker = yield* spawn(session, { feature: "done" });
            yield* completeTurn(worker.session);
            yield* atAutonomy(thread, "full");
            world.prHeads.set(12, { headRefName: worker.thread.checkout.branch!, state });
            yield* runtimes.updateThread(worker.thread.id, (t) => ({
              ...t,
              boundPr: { repo: "acme/app", number: 12, monitor: false },
            }));
            const merge = registry
              .forTransport(worker.thread.id, "worker")
              .find((t) => t.descriptor.name === "merge_when_ready")!;
            const refused = yield* merge.run({}).pipe(Effect.flip);
            expect(refused.message).toBe(
              `acme/app#12 is ${state.toLowerCase()}, so there is nothing to merge; check it with pr_status. Nobody was asked.`,
            );
            expect(yield* store.listRequests(worker.thread.id)).toEqual([]);
          }),
        );
      }).pipe(Effect.scoped),
    );
  }

  for (const autonomy of ["full", "publish"] as const) {
    it.effect.skipIf(!hasGit)(
      `refuses a change to a merged PR's intent without ownership or a card at ${autonomy}`,
      () =>
        Effect.gen(function* () {
          const world = yield* makeWorld;
          yield* withServer(
            world,
            Effect.gen(function* () {
              const store = yield* ThreadStore;
              const runtimes = yield* ThreadRuntimes;
              const registry = yield* AppToolRegistry;
              const { session, thread } = yield* openOrchestrator(world);
              const worker = yield* spawn(session, { feature: "merged" });
              yield* completeTurn(worker.session);
              yield* atAutonomy(thread, "full");
              if (autonomy === "publish")
                yield* store.updateWorkspace(thread.workspaceId!, (state) => ({
                  ...state,
                  charter: { ...state.charter, autonomy: "publish" as const },
                }));
              // The deploy PR, merged from a branch the worker never held, with its intent left.
              world.prHeads.set(21, { headRefName: DEPLOY, state: "MERGED" });
              yield* runtimes.updateThread(worker.thread.id, (t) => ({
                ...t,
                boundPr: {
                  repo: "acme/app",
                  number: 21,
                  monitor: false,
                  mergeWhenReady: {
                    method: "squash",
                    allowedBy: "user",
                    hold: "deploy window",
                    heldBy: "thread",
                    setAt: 0,
                  },
                },
              }));
              // Its badge says so; below full nothing else is read before refusing.
              yield* publishGit(world, yield* store.getThread(worker.thread.id), {
                pr: badge({
                  number: 21,
                  url: "https://github.com/acme/app/pull/21",
                  state: "MERGED",
                }),
              });
              const merge = registry
                .forTransport(worker.thread.id, "worker")
                .find((t) => t.descriptor.name === "merge_when_ready")!;
              for (const input of [{ release: true }, { hold: "later" }, {}]) {
                const refused = yield* merge.run(input).pipe(Effect.flip);
                expect(refused.message).toBe(
                  "acme/app#21 is merged, so there is nothing to merge; check it with pr_status. Nobody was asked.",
                );
              }
              expect(yield* store.listRequests(worker.thread.id)).toEqual([]);
              // Dropping it goes through, and needs nothing either.
              yield* merge.run({ enabled: false });
              expect(
                (yield* store.getThread(worker.thread.id)).boundPr?.mergeWhenReady,
              ).toBeUndefined();
              expect(yield* store.listRequests(worker.thread.id)).toEqual([]);
            }),
          );
        }).pipe(Effect.scoped),
    );
  }

  for (const autonomy of ["full", "supervised"] as const) {
    it.effect.skipIf(!hasGit)(
      `drops an intent on a merged PR without ownership or a card at ${autonomy}`,
      () =>
        Effect.gen(function* () {
          const world = yield* makeWorld;
          yield* withServer(
            world,
            Effect.gen(function* () {
              const store = yield* ThreadStore;
              const runtimes = yield* ThreadRuntimes;
              const registry = yield* AppToolRegistry;
              const { session, thread } = yield* openOrchestrator(world);
              const worker = yield* spawn(session, { feature: "merged" });
              yield* completeTurn(worker.session);
              yield* atAutonomy(thread, autonomy);
              // Merged by hand from a branch the worker never held.
              world.prHeads.set(21, { headRefName: DEPLOY, state: "MERGED" });
              yield* runtimes.updateThread(worker.thread.id, (t) => ({
                ...t,
                boundPr: {
                  repo: "acme/app",
                  number: 21,
                  monitor: false,
                  mergeWhenReady: { method: "squash", allowedBy: "user", setAt: 0 },
                },
              }));
              const merge = registry
                .forTransport(worker.thread.id, "worker")
                .find((t) => t.descriptor.name === "merge_when_ready")!;
              expect(yield* merge.delegatedAtFullAutonomy!({ enabled: false })).toBe(true);
              expect(yield* merge.run({ enabled: false })).toMatchObject({
                mergeWhenReady: false,
              });
              expect(
                (yield* store.getThread(worker.thread.id)).boundPr?.mergeWhenReady,
              ).toBeUndefined();
              expect(yield* store.listRequests(worker.thread.id)).toEqual([]);
            }),
          );
        }).pipe(Effect.scoped),
    );
  }

  it.effect.skipIf(!hasGit)("still asks before dropping another thread's intent", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const runtimes = yield* ThreadRuntimes;
          const registry = yield* AppToolRegistry;
          const { session, thread } = yield* openOrchestrator(world);
          const worker = yield* spawn(session, { feature: "mine" });
          const sibling = yield* spawn(session, { feature: "theirs" });
          yield* completeTurn(worker.session);
          yield* completeTurn(sibling.session);
          yield* atAutonomy(thread, "full");
          yield* runtimes.updateThread(sibling.thread.id, (t) => ({
            ...t,
            boundPr: {
              repo: "acme/app",
              number: 30,
              monitor: false,
              mergeWhenReady: { method: "squash", allowedBy: "user", setAt: 0 },
            },
          }));
          const merge = registry
            .forTransport(worker.thread.id, "worker")
            .find((t) => t.descriptor.name === "merge_when_ready")!;
          expect(
            yield* merge.delegatedAtFullAutonomy!({ enabled: false, threadId: sibling.thread.id }),
          ).toBe(false);
        }),
      );
    }).pipe(Effect.scoped),
  );
});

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
  type World,
} from "../orchestration/test-harness.ts";
import { badge } from "./pr-tools-kit.ts";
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

/** GitHub's own auto-merge of acme/app#12, as the fake gh keeps it. */
const armedOnGitHub = (world: World) => world.autoMerges.has("acme/app#12");

describe("GitHub's auto-merge and a gate Gram alone knows of, in either order", () => {
  const gates = {
    "a hold": { tool: "merge_when_ready", input: { hold: "independent review" } },
    "an after": { tool: "merge_when_ready", input: { after: ["acme/app#30"] } },
    "a dependency": { tool: "depends_on", input: { pr: "acme/app#30" } },
  } as const;
  for (const [gate, { tool, input }] of Object.entries(gates))
    for (const order of ["auto-merge first", "gate first"] as const)
      it.effect.skipIf(!hasGit)(`${gate}, ${order}: GitHub's auto-merge ends up off`, () =>
        Effect.gen(function* () {
          const world = yield* makeWorld;
          yield* withServer(
            world,
            Effect.gen(function* () {
              const registry = yield* AppToolRegistry;
              const { session, thread } = yield* openOrchestrator(world);
              const worker = yield* spawn(session, { feature: "ordered" });
              yield* completeTurn(worker.session);
              yield* atAutonomy(thread, "full", { mergeReviewPolicy: "bot" });
              world.prHeads.set(12, { headRefName: "feat/off-branch" });
              world.prHeads.set(30, { headRefName: "feat/prerequisite" });
              world.prBadges.set(
                "acme/app#30",
                badge({ number: 30, url: "https://github.com/acme/app/pull/30" }),
              );
              const run = (name: string, args: Record<string, unknown>) =>
                registry
                  .forTransport(worker.thread.id, "worker")
                  .find((t) => t.descriptor.name === name)!
                  .run(args);
              yield* run("pr_bind", { repo: "acme/app", number: 12 });
              if (order === "auto-merge first") {
                yield* run("set_auto_merge", {});
                expect(armedOnGitHub(world)).toBe(true);
                yield* run(tool, input);
              } else {
                yield* run(tool, input);
                yield* run("set_auto_merge", {}).pipe(Effect.flip);
              }
              expect(armedOnGitHub(world)).toBe(false);
              expect(
                world.ghCalls.filter(
                  (c) => c[2] === "merge" && !c.includes("--auto") && !c.includes("--disable-auto"),
                ),
              ).toEqual([]);
            }),
          );
        }).pipe(Effect.scoped),
      );
});

describe("a hold GitHub's auto-merge can't be turned off for", () => {
  it.effect.skipIf(!hasGit)("is recorded, and the agent is told it may still merge", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const registry = yield* AppToolRegistry;
          const { session, thread } = yield* openOrchestrator(world);
          const worker = yield* spawn(session, { feature: "stuck" });
          yield* completeTurn(worker.session);
          yield* atAutonomy(thread, "full", { mergeReviewPolicy: "bot" });
          world.prHeads.set(12, { headRefName: "feat/off-branch" });
          const run = (name: string, args: Record<string, unknown>) =>
            registry
              .forTransport(worker.thread.id, "worker")
              .find((t) => t.descriptor.name === name)!
              .run(args);
          yield* run("pr_bind", { repo: "acme/app", number: 12 });
          yield* run("set_auto_merge", {});
          world.autoMergeStuck = true;
          const refused = yield* run("merge_when_ready", { hold: "review" }).pipe(Effect.flip);
          expect(refused.message).toContain("GitHub's own auto-merge may still be armed");
          const held = (yield* store.getThread(worker.thread.id)).boundPr?.mergeWhenReady;
          expect(held?.hold).toBe("review");
        }),
      );
    }).pipe(Effect.scoped),
  );
});

describe("depends_on and GitHub's auto-merge of a PR full auto doesn't cover", () => {
  for (const [what, author, autonomy] of [
    ["another person's tracked PR at full", { login: "collaborator" }, "full"],
    ["its own PR below full", undefined, "supervised"],
  ] as const)
    it.effect.skipIf(!hasGit)(`records the dependency on ${what}, leaving GitHub alone`, () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const registry = yield* AppToolRegistry;
            const { session, thread } = yield* openOrchestrator(world);
            const worker = yield* spawn(session, { feature: "tracked" });
            yield* completeTurn(worker.session);
            yield* atAutonomy(thread, autonomy, { mergeReviewPolicy: "bot" });
            world.prHeads.set(12, {
              headRefName: "feat/theirs",
              ...(author === undefined ? {} : { author }),
            });
            world.prBadges.set(
              "acme/app#30",
              badge({ number: 30, url: "https://github.com/acme/app/pull/30" }),
            );
            const run = (name: string, args: Record<string, unknown>) =>
              registry
                .forTransport(worker.thread.id, "worker")
                .find((t) => t.descriptor.name === name)!
                .run(args);
            yield* run("pr_bind", { repo: "acme/app", number: 12 });
            // Its author armed GitHub's auto-merge.
            world.autoMerges.set("acme/app#12", { base: "main", method: "squash" });
            const declared = yield* run("depends_on", { pr: "acme/app#30" });
            expect(declared).toMatchObject({ dependsOn: ["acme/app#30"] });
            expect(JSON.stringify(declared)).toContain("was left as it is");
            expect(armedOnGitHub(world)).toBe(true);
            expect(world.ghCalls.filter((c) => c.includes("--disable-auto"))).toEqual([]);
            expect(yield* store.listRequests(worker.thread.id)).toEqual([]);
          }),
        );
      }).pipe(Effect.scoped),
    );
});

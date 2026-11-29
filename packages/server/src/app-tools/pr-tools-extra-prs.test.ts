// The PR tools on a PR a thread follows beside its main one (`extraPrs`): `pr` names it, and the
// tool works on that binding in place, never on the main PR, with the same ownership rule.
import { describe, expect, it } from "@effect/vitest";
import type { PrStatus } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { hasGit, run } from "../git/test-repo.ts";
import { MergeWhenReady } from "../git/merge-when-ready.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import {
  atAutonomy,
  completeTurn,
  GIT_HEAVY,
  makeWorld,
  openOrchestratorAcross,
  publishGit,
  spawn,
  waitReal,
  withServer,
  type World,
} from "../orchestration/test-harness.ts";
import { inServer } from "../orchestration/service-kit.ts";
import { checkoutForPr } from "../git/merge-sites.ts";
import { AppToolRegistry } from "./registry.ts";
import { armedWorkerBadge, badge, ready } from "./pr-tools-kit.ts";

const EXTRA = { repo: "acme/warehouse", number: 5 } as const;
const EXTRA_URL = "https://github.com/acme/warehouse/pull/5";

/**
 * A worker at full autonomy across shop (acme/app) and warehouse (acme/warehouse), its main PR
 * acme/app#12 and acme/warehouse#5 followed beside it, each opened by the workspace's own account.
 */
const acrossWorker = (world: World) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const registry = yield* AppToolRegistry;
    const across = yield* openOrchestratorAcross(world);
    const worker = yield* spawn(across.session, { feature: "mail-trigger", alsoIn: ["warehouse"] });
    yield* completeTurn(worker.session);
    yield* atAutonomy(across.thread, "full");
    const extraCheckout = worker.thread.extraCheckouts![0]!;
    world.prHeads.set(12, { headRefName: worker.thread.checkout.branch! });
    world.prHeads.set(5, { headRefName: extraCheckout.branch! });
    const tool = (name: string) =>
      registry.forTransport(worker.thread.id, "worker").find((t) => t.descriptor.name === name)!;
    yield* tool("pr_bind").run({ repo: "acme/app", number: 12 });
    yield* tool("pr_bind").run({ ...EXTRA, add: true });
    const publish = (main: PrStatus, extra: PrStatus) =>
      Effect.gen(function* () {
        world.prBadges.set("acme/app#12", main);
        world.prBadges.set("acme/warehouse#5", extra);
        yield* publishGit(world, yield* store.getThread(worker.thread.id), {
          pr: main,
          extraPrs: [extra],
        });
      });
    const current = () => store.getThread(worker.thread.id);
    const merges = () => world.ghCalls.filter((c) => c[2] === "merge");
    return { ...across, worker, extraCheckout, tool, publish, current, merges };
  });

const extraBadge = (overrides: Partial<PrStatus> = {}) =>
  ready({ number: 5, url: EXTRA_URL, ...overrides });

const mergeOf = (number: string, repo: string) => [
  "gh",
  "pr",
  "merge",
  number,
  "--squash",
  "--match-head-commit",
  "h1",
  "--repo",
  repo,
];

describe.skipIf(!hasGit)("the PR tools on a followed PR", () => {
  it.effect(
    "arm and merge a followed PR in place, beside the main PR's own intent",
    () =>
      inServer((world) =>
        Effect.gen(function* () {
          const w = yield* acrossWorker(world);
          yield* w.publish(armedWorkerBadge(false), extraBadge({ checks: "pending" }));
          // The main PR armed first, waiting on its checks.
          yield* w.tool("merge_when_ready").run({});
          const mainIntent = (yield* w.current()).boundPr?.mergeWhenReady;
          expect(mainIntent).toMatchObject({ allowedBy: "autonomy" });

          const armed = yield* w.tool("merge_when_ready").run({ pr: "acme/warehouse#5" });
          expect(armed).toMatchObject({ pr: "acme/warehouse#5", mergeWhenReady: true });
          const before = yield* w.current();
          expect(before.boundPr).toMatchObject({ repo: "acme/app", number: 12 });
          expect(before.boundPr?.mergeWhenReady).toEqual(mainIntent);
          expect(before.extraPrs?.[0]?.mergeWhenReady).toMatchObject({ allowedBy: "autonomy" });
          expect(yield* (yield* ThreadStore).listRequests(w.worker.thread.id)).toEqual([]);

          // Only the extra is ready: it merges, and only its intent clears.
          yield* w.publish(armedWorkerBadge(false), extraBadge());
          const after = yield* waitReal(
            "the extra's intent cleared",
            w.current().pipe(Effect.map((t) => t.extraPrs?.[0]?.mergeWhenReady === undefined && t)),
          );
          expect(w.merges()).toEqual([mergeOf("5", "acme/warehouse")]);
          expect(after.boundPr?.mergeWhenReady).toEqual(mainIntent);
          expect(after.boundPr).toMatchObject({ repo: "acme/app", number: 12 });
          expect(after.extraPrs).toMatchObject([EXTRA]);

          // The main PR's intent goes its own way once its checks pass.
          yield* w.publish(armedWorkerBadge(true), extraBadge({ state: "MERGED" }));
          yield* waitReal(
            "the main intent cleared",
            w.current().pipe(Effect.map((t) => t.boundPr?.mergeWhenReady === undefined)),
          );
          expect(w.merges()).toEqual([mergeOf("5", "acme/warehouse"), mergeOf("12", "acme/app")]);
        }),
      ),
    GIT_HEAVY,
  );

  it.effect(
    "check a main PR in an attached repo there, and keep another thread from binding an armed PR",
    () =>
      inServer((world) =>
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const w = yield* acrossWorker(world);
          yield* w.publish(armedWorkerBadge(false), extraBadge({ checks: "pending" }));
          yield* w.tool("merge_when_ready").run({ pr: "acme/warehouse#5" });

          // Another thread can follow the armed PR, but not take it as its own main PR.
          const other = yield* spawn(w.session, { feature: "stock" });
          yield* completeTurn(other.session);
          const registry = yield* AppToolRegistry;
          const otherTool = (name: string) =>
            registry
              .forTransport(other.thread.id, "worker")
              .find((t) => t.descriptor.name === name)!;
          const refused = yield* otherTool("pr_bind").run(EXTRA).pipe(Effect.flip);
          expect(refused.message).toContain(`set to merge from “${w.worker.thread.title}”`);
          expect((yield* store.getThread(other.thread.id)).boundPr).toBeUndefined();

          // Moved to the main slot, the warehouse PR is still checked in the warehouse worktree.
          yield* w.tool("merge_when_ready").run({ pr: "acme/warehouse#5", enabled: false });
          yield* w.tool("pr_bind").run(EXTRA);
          const moved = yield* w.current();
          expect(moved.boundPr).toMatchObject(EXTRA);
          expect(yield* checkoutForPr(store, moved, EXTRA)).toMatchObject({
            checkout: { path: w.extraCheckout.path },
            projectId: w.other.id,
          });
        }),
      ),
    GIT_HEAVY,
  );

  it.effect(
    "watch a followed PR's CI with pr, and refuse a pr the thread doesn't bind",
    () =>
      inServer((world) =>
        Effect.gen(function* () {
          const w = yield* acrossWorker(world);
          yield* w.tool("pr_monitor").run({ pr: "acme/warehouse#5" });
          const thread = yield* w.current();
          expect(thread.extraPrs?.[0]).toMatchObject({ ...EXTRA, monitor: true });
          expect(thread.boundPr).toMatchObject({ repo: "acme/app", number: 12, monitor: false });
          for (const name of ["pr_monitor", "local_check"]) {
            const refused = yield* w.tool(name).run({ pr: "acme/warehouse#99" }).pipe(Effect.flip);
            expect(refused.message, name).toContain("isn't a pull request this thread binds");
          }
          expect(yield* w.current()).toEqual(thread);
        }),
      ),
    GIT_HEAVY,
  );

  it.effect(
    "check a followed PR in its own repo's checkout, under its project, only with its head there",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const ran: Array<{ readonly command: string; readonly has: (sha: string) => string }> = [];
        world.localCheckRunner = (dir, _log, check) =>
          Effect.sync(() => {
            const objects = run(dir, "cat-file", "--batch-all-objects", "--batch-check");
            ran.push({
              command: check.command,
              has: (sha) => (objects.includes(`${sha} commit`) ? "commit" : "missing"),
            });
            return { ok: true };
          });
        yield* withServer(
          world,
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const w = yield* acrossWorker(world);
            yield* store.updateProjectLocalCheckAudited(
              w.other.id,
              [
                {
                  key: "project.localCheck.command",
                  path: ["localCheck", "command"],
                  before: undefined,
                  after: "warehouse-check",
                },
              ],
              {
                at: 1,
                threadId: w.thread.id,
                proposerRole: "orchestrator",
                scope: "project",
                approvedBy: "user",
                approvedAt: 1,
                changes: [],
                shown: [],
              },
              w.other.localCheckRevision!,
            );
            yield* store.updateWorkspace(w.workspaceId, (state) => ({
              ...state,
              charter: { ...state.charter, mergeReviewPolicy: "solo" },
            }));
            const extraDir = w.extraCheckout.path;
            writeFileSync(join(extraDir, "dock.txt"), "dock\n");
            run(extraDir, "add", "dock.txt");
            run(extraDir, "commit", "-q", "-m", "dock");
            const head = run(extraDir, "rev-parse", "HEAD").trim();
            const base = run(w.other.root, "rev-parse", "HEAD").trim();
            const open = badge({
              number: 5,
              url: EXTRA_URL,
              mergeState: "CLEAN",
              baseRefOid: base,
              checks: "pending",
            });

            // Full autonomy holds for the followed PR too: its head checked out nowhere the
            // worker holds, Gram runs nothing and refuses rather than asking the user.
            world.prHeads.set(5, { headRefName: "elsewhere", headRefOid: "f".repeat(40) });
            yield* w.publish(armedWorkerBadge(false), { ...open, headRefOid: "f".repeat(40) });
            const refused = yield* w
              .tool("local_check")
              .run({ pr: "acme/warehouse#5" })
              .pipe(Effect.flip);
            expect(refused.message).toContain("checked out");
            expect(yield* store.listRequests(w.worker.thread.id)).toEqual([]);
            expect(ran).toEqual([]);

            // With its head in the warehouse worktree, the check runs there under warehouse's
            // own configured command; shop has none.
            world.prHeads.set(5, { headRefName: w.extraCheckout.branch!, headRefOid: head });
            yield* w.publish(armedWorkerBadge(false), { ...open, headRefOid: head });
            yield* w.tool("local_check").run({ pr: "acme/warehouse#5" });
            yield* waitReal(
              "the check",
              Effect.sync(() => ran.length > 0),
            );
            expect(ran[0]?.command).toBe("warehouse-check");
            expect(ran[0]!.has(head)).toBe("commit");

            // Made the main PR, pr_status reads the gate of warehouse's own check, not shop's.
            yield* w.tool("pr_unbind").run({});
            yield* w.tool("pr_bind").run(EXTRA);
            expect((yield* w.current()).boundPr).toMatchObject(EXTRA);
            const status = (yield* w.tool("pr_status").run({})) as Record<string, unknown>;
            expect(status["mergeReviewPolicy"]).toBe("solo");
            expect(status["localGate"]).toBeUndefined();
          }),
        );
      }).pipe(Effect.scoped),
    GIT_HEAVY,
  );

  it.effect(
    "won't set a followed PR to merge while another thread has it set, before any card",
    () =>
      inServer((world) =>
        Effect.gen(function* () {
          const w = yield* acrossWorker(world);
          const runtimes = yield* ThreadRuntimes;
          const other = yield* runtimes.create({
            projectRoot: world.repo,
            checkout: { kind: "main", path: world.repo },
          });
          yield* runtimes.updateThread(other.id, (t) => ({
            ...t,
            extraPrs: [
              {
                ...EXTRA,
                monitor: false,
                mergeWhenReady: { method: "squash", allowedBy: "user", setAt: 1 },
              },
            ],
          }));
          yield* atAutonomy(w.thread, "publish");
          const refused = yield* w
            .tool("merge_when_ready")
            .run({ pr: "acme/warehouse#5" })
            .pipe(Effect.flip, Effect.timeout("10 seconds"));
          expect(refused.message).toContain("already set to merge from");
          expect(yield* (yield* ThreadStore).listRequests(w.worker.thread.id)).toEqual([]);
          expect((yield* w.current()).extraPrs?.[0]?.mergeWhenReady).toBeUndefined();
        }),
      ),
    GIT_HEAVY,
  );

  it.effect(
    "a look at one followed PR leaves the main PR's merge being launched to finish",
    () =>
      inServer((world) =>
        Effect.gen(function* () {
          const w = yield* acrossWorker(world);
          const gate = yield* Deferred.make<void>();
          let started = 0;
          world.mergeLaunch = Effect.sync(() => void started++).pipe(
            Effect.andThen(Deferred.await(gate)),
          );
          yield* w.publish(armedWorkerBadge(true), extraBadge({ checks: "pending" }));
          yield* w.tool("merge_when_ready").run({});
          yield* waitReal(
            "the main PR's launch",
            Effect.sync(() => started > 0),
          );
          // As the followed PR's local check ending, or its own new state, looks at it again.
          yield* (yield* MergeWhenReady).check(w.worker.thread.id, EXTRA);
          yield* Deferred.succeed(gate, undefined);
          yield* waitReal(
            "the main PR's intent cleared",
            w.current().pipe(Effect.map((t) => t.boundPr?.mergeWhenReady === undefined)),
          );
          expect(w.merges()).toEqual([mergeOf("12", "acme/app")]);
        }),
      ),
    GIT_HEAVY,
  );
});

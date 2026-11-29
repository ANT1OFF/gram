// rerun_failed_jobs: an orchestrator reruns the failed CI jobs on its own worker's PR, once per
// head, through a synthetic GitHub (`fakeGh`) whose login the world sets, never the host's.
import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { hasGit } from "../git/test-repo.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { TEST_GH_LOGIN } from "../orchestration/test-gh.ts";
import {
  atAutonomy,
  completeTurn,
  makeWorld,
  openOrchestrator,
  spawn,
  withServer,
  type World,
} from "../orchestration/test-harness.ts";
import { CI_RERUN_EVENT } from "./ci-rerun-tool.ts";
import { AppToolRegistry } from "./registry.ts";

const HEAD = "a".repeat(40);
const NEXT = "b".repeat(40);

const failedOn = (world: World, head: string, status = "completed") =>
  world.headRuns.set(head, [
    { id: 101, workflow_id: 1, name: "Application checks", status, conclusion: "failure" },
    {
      id: 90,
      workflow_id: 1,
      name: "Application checks",
      status: "completed",
      conclusion: "success",
    },
    { id: 102, workflow_id: 2, name: "PR title", status: "completed", conclusion: "success" },
  ]);

const reruns = (world: World) =>
  world.ghCalls.filter((call) => call.some((arg) => arg.endsWith("/rerun-failed-jobs")));

/** An orchestrator at full autonomy with a worker that binds acme/app#12 at `HEAD`. */
const setUp = (world: World) =>
  Effect.gen(function* () {
    world.ghLogin = TEST_GH_LOGIN;
    const { session, thread, workspaceId } = yield* openOrchestrator(world);
    const worker = yield* spawn(session, { feature: "flaky", title: "Flaky" });
    yield* completeTurn(worker.session);
    world.prHeads.set(12, { headRefName: worker.thread.checkout.branch!, headRefOid: HEAD });
    yield* worker.session.callTool("pr_bind", { repo: "acme/app", number: 12 });
    const orchestrator = yield* atAutonomy(thread, "full");
    const registry = yield* AppToolRegistry;
    const definition = registry.definitions.find((t) => t.descriptor.name === "rerun_failed_jobs")!;
    const refusal = (caller: ThreadId, input: Record<string, unknown>) =>
      definition.resolve!(caller, input).pipe(
        Effect.flip,
        Effect.map((e) => e.message),
      );
    return { thread, orchestrator, worker, workspaceId, definition, refusal };
  });

describe.skipIf(!hasGit)("rerun_failed_jobs", () => {
  it.effect(
    "reruns the failed run's failed jobs once per head, records who asked, and gives a new head its own",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const { thread, orchestrator, worker, workspaceId, refusal } = yield* setUp(world);
            failedOn(world, HEAD);

            const result = yield* orchestrator.callTool("rerun_failed_jobs", {
              threadId: worker.thread.id,
            });
            expect(result).toMatchObject({
              pr: "acme/app#12",
              head: HEAD,
              rerun: [{ id: 101, name: "Application checks" }],
            });
            expect(reruns(world)).toEqual([
              [
                "gh",
                "api",
                "-X",
                "POST",
                "repos/acme/app/actions/runs/101/rerun-failed-jobs",
                "--include",
              ],
            ]);
            const recorded = yield* store.listOrchestrationEventsAfter(workspaceId, 0, [
              CI_RERUN_EVENT,
            ]);
            expect(recorded.map((event) => event.data)).toEqual([
              {
                threadId: worker.thread.id,
                by: thread.id,
                repo: "acme/app",
                number: 12,
                head: HEAD,
                runs: [{ id: 101, name: "Application checks" }],
              },
            ]);

            // The rerun failed again: the same head gets no second one.
            world.headRuns.get(HEAD)![0]!.status = "completed";
            world.headRuns.get(HEAD)![0]!.conclusion = "failure";
            expect(yield* refusal(thread.id, { threadId: worker.thread.id })).toContain(
              "already rerun at head aaaaaaa",
            );
            expect(reruns(world)).toHaveLength(1);

            // A push: the new head gets one of its own.
            world.prHeads.set(12, {
              headRefName: worker.thread.checkout.branch!,
              headRefOid: NEXT,
            });
            failedOn(world, NEXT);
            world.headRuns.set(NEXT, [{ ...world.headRuns.get(NEXT)![0]!, id: 201 }]);
            yield* orchestrator.callTool("rerun_failed_jobs", { threadId: worker.thread.id });
            expect(reruns(world).at(-1)?.[4]).toBe(
              "repos/acme/app/actions/runs/201/rerun-failed-jobs",
            );
          }),
        );
      }).pipe(Effect.scoped),
    { timeout: 90_000 },
  );

  it.effect(
    "refuses a worker, a thread outside the workspace, a PR another account opened and a run still going",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const runtimes = yield* ThreadRuntimes;
            const { thread, worker, definition, refusal } = yield* setUp(world);
            failedOn(world, HEAD);

            // A worker asks its orchestrator; it may not rerun itself.
            expect(definition.audience).toEqual(["orchestrator"]);
            expect(yield* refusal(worker.thread.id, { threadId: worker.thread.id })).toContain(
              "Only an orchestrator reruns CI",
            );

            // A thread the orchestrator didn't spawn, outside its workspace.
            const plain = yield* runtimes.create({
              projectRoot: world.repo,
              checkout: { kind: "main", path: world.repo },
              input: { text: "unrelated" },
            });
            expect(yield* refusal(thread.id, { threadId: plain.id })).toContain(
              "isn't a worker you spawned",
            );
            expect(yield* refusal(plain.id, { threadId: worker.thread.id })).toContain(
              "Only an orchestrator",
            );

            // The worker's PR in another repo than the one named.
            expect(
              yield* refusal(thread.id, { threadId: worker.thread.id, repo: "acme/other" }),
            ).toContain("has no pull request in acme/other");
            expect(
              yield* refusal(thread.id, { threadId: worker.thread.id, repo: "acme/app; rm -rf /" }),
            ).toContain("owner/repo");

            // A PR the workspace's account didn't open isn't the worker's own.
            world.prHeads.set(12, {
              headRefName: worker.thread.checkout.branch!,
              headRefOid: HEAD,
              author: { login: "collaborator" },
            });
            expect(yield* refusal(thread.id, { threadId: worker.thread.id })).toContain(
              "opened by collaborator",
            );
            world.prHeads.set(12, {
              headRefName: worker.thread.checkout.branch!,
              headRefOid: HEAD,
            });

            // Still running: GitHub would refuse it too, and the head's one rerun is kept.
            failedOn(world, HEAD, "in_progress");
            expect(yield* refusal(thread.id, { threadId: worker.thread.id })).toContain(
              "is still running; set a wake on checksSettled",
            );

            // Nothing failed: nothing to rerun.
            world.headRuns.set(HEAD, [
              {
                id: 102,
                workflow_id: 2,
                name: "PR title",
                status: "completed",
                conclusion: "success",
              },
            ]);
            expect(yield* refusal(thread.id, { threadId: worker.thread.id })).toContain(
              "nothing to rerun",
            );
            expect(reruns(world)).toEqual([]);
          }),
        );
      }).pipe(Effect.scoped),
    { timeout: 90_000 },
  );

  it.effect(
    "asks the user below full autonomy",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { thread, worker, definition } = yield* setUp(world);
            failedOn(world, HEAD);
            const input = { threadId: worker.thread.id };
            const target = yield* definition.resolve!(thread.id, input);
            expect(yield* definition.delegatedAtFullAutonomy!(thread.id, input, target)).toBe(true);
            yield* atAutonomy(thread, "publish");
            expect(yield* definition.delegatedAtFullAutonomy!(thread.id, input, target)).toBe(
              false,
            );
            expect(definition.descriptor.class).toBe("outward");
          }),
        );
      }).pipe(Effect.scoped),
    { timeout: 90_000 },
  );
});

// rerun_failed_jobs: an orchestrator reruns the failed CI jobs on its own worker's PR, once per
// head, through a synthetic GitHub (`fakeGh`) whose login the world sets, never the host's. Calls go
// through the gated binding (`forTransport`), as a session's do; `session.callTool` has no gate.
import { describe, expect, it } from "@effect/vitest";
import type { ThreadId, WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { hasGit } from "../git/test-repo.ts";
import { Orchestration } from "../orchestration/service.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { TEST_GH_LOGIN } from "../orchestration/test-gh.ts";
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
import { CI_RERUN_EVENT } from "./ci-rerun-tool.ts";
import { AppToolRegistry } from "./registry.ts";

const TOOL = "rerun_failed_jobs";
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

/** An orchestrator at `autonomy` with a worker that binds acme/app#12 at `HEAD`. */
const setUp = (world: World, autonomy: "full" | "publish" = "full") =>
  Effect.gen(function* () {
    world.ghLogin = TEST_GH_LOGIN;
    const { session, thread, workspaceId } = yield* openOrchestrator(world);
    const worker = yield* spawn(session, { feature: "flaky", title: "Flaky" });
    yield* completeTurn(worker.session);
    world.prHeads.set(12, { headRefName: worker.thread.checkout.branch!, headRefOid: HEAD });
    yield* worker.session.callTool("pr_bind", { repo: "acme/app", number: 12 });
    yield* atAutonomy(thread, "full");
    if (autonomy !== "full") yield* atAutonomy(thread, autonomy);
    const registry = yield* AppToolRegistry;
    const tool = registry
      .forTransport(thread.id, "orchestrator")
      .find((t) => t.descriptor.name === TOOL)!;
    const definition = registry.definitions.find((t) => t.descriptor.name === TOOL)!;
    const refusal = (caller: ThreadId, input: Record<string, unknown>) =>
      definition.resolve!(caller, input).pipe(
        Effect.flip,
        Effect.map((e) => e.message),
      );
    return { thread, worker, workspaceId, registry, tool, refusal };
  });

const recordedOf = (workspaceId: WorkspaceId) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    return yield* store.listOrchestrationEventsAfter(workspaceId, 0, [CI_RERUN_EVENT]);
  });

describe.skipIf(!hasGit)("rerun_failed_jobs", () => {
  it.effect(
    "at full reruns the failed run's failed jobs with no card, once per head, and gives a new head its own",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const { thread, worker, workspaceId, tool, refusal } = yield* setUp(world);
            failedOn(world, HEAD);

            const result = yield* tool.run({ threadId: worker.thread.id });
            expect(result).toMatchObject({
              pr: "acme/app#12",
              head: HEAD,
              rerun: [{ id: 101, name: "Application checks" }],
            });
            expect(yield* store.listRequests(thread.id)).toEqual([]);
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
            expect((yield* recordedOf(workspaceId)).map((event) => event.data)).toEqual([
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
            yield* tool.run({ threadId: worker.thread.id });
            expect(reruns(world).at(-1)?.[4]).toBe(
              "repos/acme/app/actions/runs/201/rerun-failed-jobs",
            );
          }),
        );
      }).pipe(Effect.scoped),
    { timeout: 90_000 },
  );

  it.effect(
    "a call cut off after GitHub took the rerun still spends the head",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { worker, workspaceId, tool } = yield* setUp(world);
            let cut: (() => void) | undefined;
            let conclusion: string | null = "failure";
            const run = { id: 101, workflow_id: 1, name: "Checks", status: "completed" };
            Object.defineProperty(run, "conclusion", {
              get: () => conclusion,
              // The fake's POST handler sets this once "GitHub" has accepted the rerun.
              set: (value: string | null) => {
                conclusion = value;
                cut?.();
              },
              enumerable: true,
            });
            world.headRuns.set(HEAD, [run as never]);
            // As http-mcp does on a client cancel or disconnect: the call's fiber is interrupted.
            const fiber = yield* Effect.forkScoped(tool.run({ threadId: worker.thread.id }));
            cut = () => fiber.interruptUnsafe();
            yield* Fiber.await(fiber);
            cut = undefined;
            expect(reruns(world)).toHaveLength(1);
            expect(yield* recordedOf(workspaceId)).toHaveLength(1);
            // The rerun ran and failed again; the orchestrator asks once more.
            run.status = "completed";
            conclusion = "failure";
            yield* Effect.exit(tool.run({ threadId: worker.thread.id }));
            expect(reruns(world)).toHaveLength(1);
          }),
        );
      }).pipe(Effect.scoped),
    { timeout: 90_000 },
  );

  it.effect(
    "reruns only runs of the PR's own head, branch and repo",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { worker, tool } = yield* setUp(world);
            const failure = { status: "completed", conclusion: "failure" } as const;
            world.headRuns.set(HEAD, [
              { id: 101, workflow_id: 1, name: "Checks", ...failure },
              // The same workflow dispatched on main at this sha, newer: neither hides nor joins it.
              {
                id: 300,
                workflow_id: 1,
                name: "Checks",
                event: "workflow_dispatch",
                head_branch: "main",
                ...failure,
              },
              // A fork's PR at the same sha, still running: it doesn't hold the call.
              {
                id: 301,
                workflow_id: 1,
                name: "Checks",
                head_repository: { full_name: "fork-owner/app" },
                status: "in_progress",
                conclusion: null,
              },
              // A run the server answered for another sha.
              { id: 302, workflow_id: 2, name: "E2E", head_sha: NEXT, ...failure },
            ]);
            expect(yield* tool.run({ threadId: worker.thread.id })).toMatchObject({
              rerun: [{ id: 101 }],
            });
            expect(reruns(world).map((call) => call[4])).toEqual([
              "repos/acme/app/actions/runs/101/rerun-failed-jobs",
            ]);
          }),
        );
      }).pipe(Effect.scoped),
    { timeout: 90_000 },
  );

  it.effect(
    "is bound for no worker, and refuses a non-orchestrator, a foreign thread, another account's PR and a run still going",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const runtimes = yield* ThreadRuntimes;
            const { thread, worker, registry, refusal } = yield* setUp(world);
            failedOn(world, HEAD);

            // A worker asks its orchestrator; it may not rerun itself.
            expect(yield* registry.audienceOf(worker.thread.id)).toBe("worker");
            for (const audience of ["worker", "plain", "dream"] as const)
              expect(
                registry
                  .forTransport(worker.thread.id, audience)
                  .find((t) => t.descriptor.name === TOOL),
              ).toBeUndefined();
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

  for (const when of ["publish", "paused"] as const)
    it.effect(
      `raises a card and sends nothing ${when === "publish" ? "below full autonomy" : "at full in a paused workspace"}`,
      () =>
        Effect.gen(function* () {
          const world = yield* makeWorld;
          yield* withServer(
            world,
            Effect.gen(function* () {
              const store = yield* ThreadStore;
              const orchestration = yield* Orchestration;
              const { thread, worker, workspaceId, tool } = yield* setUp(
                world,
                when === "publish" ? "publish" : "full",
              );
              failedOn(world, HEAD);
              if (when === "paused") yield* orchestration.setPaused(workspaceId, true);
              yield* Effect.forkScoped(Effect.exit(tool.run({ threadId: worker.thread.id })));
              const card = yield* waitReal(
                "the rerun card",
                store.listRequests(thread.id).pipe(Effect.map((all) => all[0])),
              );
              expect(card).toMatchObject({ displayName: TOOL });
              expect(reruns(world)).toEqual([]);
            }),
          );
        }).pipe(Effect.scoped),
      { timeout: 90_000 },
    );
});

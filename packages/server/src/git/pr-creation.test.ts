import { repositoryOfIdentity } from "../host/repos.ts";
import { expect, it } from "@effect/vitest";
import { WorkspaceId, ProjectId, ThreadId } from "@gram/contracts";
import { creationScope } from "../persistence/pr-creations.ts";
import { Proc } from "@gram/git";
import * as Effect from "effect/Effect";
import {
  completeTurn,
  makeWorld,
  openOrchestrator,
  spawn,
  withServer,
} from "../orchestration/test-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { SqlClient } from "../platform/unstable.ts";
import { prCreateHandlers } from "../rpc/handlers/pr-create.ts";
import { GitRefresh } from "./platform.ts";
import { hasGit } from "./test-repo.ts";

const output = (stdout: string, status = 0) => ({
  stdout,
  stderr: "",
  status,
  truncated: false,
});

it.effect.skipIf(!hasGit)(
  "only a successful, unambiguous creation for the same worker checkout leaves a permanent receipt",
  () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const owner = yield* withServer(
        world,
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const sql = yield* SqlClient.SqlClient;
          const { session, workspaceId } = yield* openOrchestrator(world);
          const worker = yield* spawn(session, { feature: "checkout" });
          yield* completeTurn(worker.session);
          const { id, checkout } = worker.thread;
          const before = yield* store.updateThread(id, (t) => ({
            ...t,
            checkout: { ...t.checkout, branchMade: true },
          }));
          const receipts = sql`SELECT worker,workspace,repo,number,branch FROM pr_creations ORDER BY number`;
          const create = (
            number: number,
            scenario = "normal",
            during: Effect.Effect<void> = Effect.void,
          ) =>
            Effect.gen(function* () {
              let created = false;
              const url = `https://github.com/acme/app/pull/${number}`;
              const handlers = yield* prCreateHandlers.pipe(
                Effect.provide(GitRefresh.layer),
                Effect.provideService(Proc, {
                  run: (bin, args, options) =>
                    Effect.gen(function* () {
                      expect(options.cwd).toBe(checkout.path);
                      if (bin === "git") {
                        if (args[0] === "symbolic-ref" && scenario.startsWith("head")) {
                          const reply = output(
                            `refs/heads/${checkout.branch}${scenario === "headPrefix" ? "extra" : ""}\n`,
                            scenario === "headStatus" ? 1 : 0,
                          );
                          return { ...reply, truncated: scenario === "headTrunc" };
                        }
                        if (args[0] === "symbolic-ref")
                          return output(
                            "refs/heads/" +
                              ((scenario === "branch" && created) ||
                              (scenario === "before" && !created)
                                ? "other"
                                : checkout.branch),
                          );
                        expect(args).toEqual(["remote", "get-url", "--all", "origin"]);
                        if (scenario === "retarget")
                          return output("https://github.com/acme/secret.git");
                        if (scenario === "port")
                          return output("https://github.com:8443/acme/app.git");
                        if (scenario === "sshPort")
                          return output("ssh://git@github.com:443/acme/app.git");
                        if (scenario === "originStatus")
                          return output("https://github.com/acme/app.git", 1);
                        if (scenario === "originTrunc")
                          return { ...output("https://github.com/acme/app.git"), truncated: true };
                        if (scenario === "case") return output("git@github.com:Acme/APP.git");
                        if (scenario === "multiple")
                          return output("https://github.com/acme/app.git\n\n");
                        if (scenario === "different")
                          return output("https://github.com/acme/other.git");
                        return output(
                          scenario === "origin"
                            ? "https://example.org/acme/app.git"
                            : "https://github.com/acme/app.git",
                        );
                      }
                      expect(bin).toBe("gh");
                      expect(args.slice(0, 2)).toEqual(["pr", "create"]);
                      created = true;
                      yield* during;
                      if (scenario === "retarget")
                        return output(url.replace("acme/app", "acme/secret"));
                      if (scenario === "park")
                        yield* store
                          .updateThread(id, (t) => ({ ...t, parked: true }))
                          .pipe(Effect.orDie);
                      if (scenario === "ambiguous")
                        return output("https://github.com/acme/app/pull/99\n" + url);
                      if (scenario === "host")
                        return output(url.replace("github.com", "example.org"));
                      if (scenario === "truncated") return { ...output(url), truncated: true };
                      return output(url, scenario === "failed" ? 1 : 0);
                    }),
                }),
              );
              return yield* handlers["pr.create"]({
                threadId: id,
                title: "Change",
                body: "",
                base: "main",
                draft: false,
              });
            });
          yield* store.updateThread(id, (t) => ({
            ...t,
            boundPr: { repo: "acme/app", number: 1, monitor: false },
          }));
          expect(yield* receipts).toEqual([]);
          expect((yield* create(2, "failed").pipe(Effect.flip))._tag).toBe("InvalidState");
          for (const [n, scenario] of [
            "branch",
            "origin",
            "ambiguous",
            "host",
            "truncated",
            "before",
            "different",
            "multiple",
            "port",
            "sshPort",
            "originStatus",
            "originTrunc",
            "headStatus",
            "headTrunc",
            "headPrefix",
            "retarget",
          ].entries()) {
            const number = scenario === "retarget" ? 150 : n + 30;
            const result = yield* create(number, scenario);
            expect(result.number).toBe(number);
            const bound = (yield* store.getThread(id)).boundPr;
            expect(bound?.number).toBe(number);
            if (scenario === "retarget") {
              expect(repositoryOfIdentity(before.checkout.cloneIdentity!)).toBe(
                "github.com/acme/app",
              );
              expect(result.repo).toBe("acme/secret");
              expect(bound?.repo).toBe("acme/secret");
            }
            expect(yield* receipts, scenario).toEqual([]);
          }
          const scope = creationScope(before)!;
          const boss = yield* store.getThread(scope.orchestrator);
          const ws = yield* store.getWorkspace(workspaceId);
          const other = ThreadId.make("other");
          const elsewhere = WorkspaceId.make("elsewhere");
          for (const [n, patch] of [
            { worker: other },
            { workerCreatedAt: before.createdAt + 1 },
            { branch: "another" },
            { project: ProjectId.make("elsewhere") },
            { checkout: "/elsewhere" },
            { workspace: elsewhere },
            { orchestrator: other },
            { identity: "unknown" },
          ].entries()) {
            const number = 100 + n;
            yield* store.recordPrCreation(
              { ...scope, ...patch },
              { repo: "acme/app", number, url: `https://github.com/acme/app/pull/${number}` },
              Date.now(),
            );
            expect(yield* receipts).toEqual([]);
          }
          const during: ReadonlyArray<Effect.Effect<unknown, unknown>> = [
            store.updateThread(id, (t) => {
              const { branchMade: _, ...inherited } = t.checkout;
              return { ...t, checkout: inherited };
            }),
            store.updateThread(id, (t) => ({ ...t, checkout: { ...t.checkout, untrusted: true } })),
            store.updateThread(id, (t) => ({
              ...t,
              checkout: { ...t.checkout, cloneIdentity: "github.com/acme/secret" },
            })),
            store.updateThread(id, (t) => ({ ...t, createdAt: t.createdAt + 1 })),
            store.updateThread(id, (t) => ({ ...t, checkout: { ...t.checkout, branch: "other" } })),
            store.updateThread(id, (t) => ({
              ...t,
              checkout: { ...t.checkout, path: "/elsewhere" },
            })),
            store.updateThread(id, (t) => ({ ...t, currentCheckout: t.checkout })),
            store.updateThread(id, (t) => ({
              ...t,
              spawnedBy: { ...t.spawnedBy!, threadId: other },
            })),
            store.updateThread(id, (t) => ({ ...t, workspaceId: elsewhere })),
            store.updateThread(id, (t) => ({ ...t, projectId: ProjectId.make("elsewhere") })),
            store.updateWorkspace(workspaceId, (w) => ({
              ...w,
              workspace: { ...w.workspace, orchestratorThreadId: other },
            })),
            store.updateWorkspace(workspaceId, (w) => ({
              ...w,
              workspace: { ...w.workspace, projectIds: [ProjectId.make("elsewhere")] },
            })),
            store.updateThread(boss.id, ({ role: _, ...rest }) => rest),
            store.updateThread(boss.id, (t) => ({ ...t, workspaceId: elsewhere })),
          ];
          for (const [n, change] of during.entries()) {
            yield* create(120 + n, "normal", change.pipe(Effect.asVoid, Effect.orDie));
            expect(yield* receipts, String(n)).toEqual([]);
            yield* store.updateThread(id, () => before);
            yield* store.updateThread(boss.id, () => boss);
            yield* store.putWorkspace(ws);
          }
          yield* sql`CREATE TRIGGER block_proof BEFORE INSERT ON pr_creations BEGIN SELECT RAISE(ABORT,'cannot save proof'); END`;
          expect((yield* create(20)).number).toBe(20);
          yield* sql`DROP TRIGGER block_proof`;
          expect(yield* receipts).toEqual([]);
          yield* store.recordPrMergeDecision({
            repo: "acme/app",
            number: 10,
            kind: "stopped",
            actor: "user",
          });
          yield* create(10);
          expect(yield* store.prMergeDecision({ repo: "acme/app", number: 10 })).toMatchObject({
            kind: "stopped",
          });
          yield* create(11, "case");
          expect(yield* store.prMergeDecision({ repo: "acme/app", number: 11 })).toBeUndefined();
          expect((yield* store.getThread(id)).boundPr?.mergeWhenReady).toBeUndefined();
          yield* create(12, "park");
          expect(yield* receipts).toEqual(
            [10, 11].map((number) => ({
              worker: id,
              workspace: workspaceId,
              repo: "acme/app",
              number,
              branch: before.checkout.branch,
            })),
          );
          return id;
        }),
      );
      yield* withServer(
        world,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          expect(
            yield* sql`SELECT worker FROM pr_creations WHERE repo='ACME/APP' AND number=11`,
          ).toEqual([{ worker: owner }]);
        }),
      );
    }).pipe(Effect.scoped),
);

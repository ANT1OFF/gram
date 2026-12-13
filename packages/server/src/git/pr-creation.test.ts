import { expect, it } from "@effect/vitest";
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
          const before = yield* store.getThread(id);
          const receipts = sql`SELECT worker,workspace,repo,number,branch FROM pr_creations ORDER BY number`;
          const create = (number: number, scenario = "normal") =>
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
                        if (args[0] === "symbolic-ref")
                          return output(
                            "refs/heads/" +
                              ((scenario === "branch" && created) ||
                              (scenario === "before" && !created)
                                ? "other"
                                : checkout.branch),
                          );
                        expect(args).toEqual(["remote", "get-url", "--all", "origin"]);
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
          ].entries()) {
            const result = yield* create(n + 30, scenario);
            expect(result.number).toBe(n + 30);
            expect((yield* store.getThread(id)).boundPr?.number).toBe(n + 30);
            expect(yield* receipts, scenario).toEqual([]);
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
          yield* create(11);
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

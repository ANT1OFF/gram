import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { soloPr } from "../app-tools/pr-tools-solo-kit.ts";
import { makeWorld, withServer, waitReal } from "../orchestration/test-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { SqlClient } from "../platform/unstable.ts";
import { creationScope } from "../persistence/pr-creations.ts";
import { configured } from "./local-checks-fixture.ts";
import { MergeWhenReady } from "./merge-when-ready.ts";
import { hasGit, run, write } from "./test-repo.ts";

for (const next of ["CI", "manual"] as const)
  it.effect.skipIf(!hasGit || process.platform === "win32")(
    `default waits before local setup, then accepts ${next}`,
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        let runs = 0;
        world.localCheckRunner = () =>
          Effect.sync(() => {
            runs++;
            return { ok: true };
          });
        yield* withServer(
          world,
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const sql = yield* SqlClient.SqlClient;
            const pr = yield* soloPr(world, false);
            yield* store.updateWorkspace(pr.workspaceId, (w) => ({
              ...w,
              charter: { ...w.charter, mergeDefault: "whenReady" },
            }));
            yield* configured(world.repo, { command: "invented", setup: { source: "repository" } });
            const path = pr.thread.checkout.path;
            const hook = join(path, ".gram", "setup");
            const marker = join(world.dir, "setup-ran");
            write(hook, `#!/bin/sh\ntouch "${marker}"\n`);
            chmodSync(hook, 0o755);
            run(path, "add", ".gram/setup");
            const head = pr.pushNext("setup.txt");
            const base = pr.moveBase("base.txt");
            yield* pr.publish(base, head);
            const ref = { repo: "acme/app", number: 12 };
            const worker = yield* store.updateThread(pr.threadId, (t) => ({
              ...t,
              checkout: { ...t.checkout, branchMade: true },
            }));
            yield* store.recordPrCreation(
              creationScope(worker)!,
              { ...ref, url: "https://github.com/acme/app/pull/12" },
              Date.now(),
              yield* store.defaultPeriod(pr.workspaceId),
            );
            const attempt = yield* store.takeDefaultAttempt(pr.threadId, ref);
            expect(attempt).toBeDefined();
            const armed = yield* store.armDefault(pr.threadId, ref, attempt!);
            expect(armed?.boundPr?.mergeWhenReady?.defaultAuthorization).toBeDefined();
            const engine = yield* MergeWhenReady;
            yield* engine.check(pr.threadId);
            expect((yield* store.getThread(pr.threadId)).boundPr?.mergeWaiting?.why).toBe(
              "Re-arm manually to request setup approval.",
            );
            expect(yield* store.listRequests(pr.threadId)).toEqual([]);
            expect(yield* sql`SELECT key FROM local_checks`).toEqual([]);
            expect(existsSync(marker)).toBe(false);
            expect(pr.merges()).toEqual([]);
            if (next === "CI") {
              yield* pr.publish(base, head, "passing");
              yield* pr.merged;
              expect(pr.merges()).toHaveLength(1);
            } else {
              yield* pr.tool("merge_when_ready").run({});
              yield* waitReal(
                "the manual setup request",
                store.listRequests(pr.threadId).pipe(Effect.map((cards) => cards[0])),
              );
              expect(yield* store.listRequests(pr.threadId)).toHaveLength(1);
            }
            expect(runs).toBe(0);
            expect(existsSync(marker)).toBe(false);
          }),
        );
      }).pipe(Effect.scoped),
  );

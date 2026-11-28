// Gram's own check runs a PR's code on this machine, outside the agent's sandbox, so whose PR it
// is and that its head is checked out in the worker's worktree are read again right before any
// check starts: an earlier status-only local_check never vouches for a later binding or checkout.
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { hasGit, run } from "../git/test-repo.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { makeWorld, publishGit, waitReal, withServer } from "../orchestration/test-harness.ts";
import { badge } from "./pr-tools-kit.ts";
import { soloPr } from "./pr-tools-solo-kit.ts";

describe("revalidating a local check right before it starts", () => {
  for (const change of ["rebound to a bot's PR at the same head", "switched off the head"] as const)
    it.effect.skipIf(!hasGit)(`starts none once ${change} after a status-only call`, () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        let started = 0;
        world.localCheckRunner = () =>
          Effect.sync(() => void started++).pipe(Effect.andThen(Effect.never));
        yield* withServer(
          world,
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const pr = yield* soloPr(world);
            const base = pr.moveBase("base.txt");
            yield* pr.publish(base);
            // Verified as its own and its head checked out here: a status-only call reads it.
            expect(yield* pr.tool("local_check").run({ rerun: false })).toMatchObject({
              status: "none",
            });
            let number = 12;
            if (change === "rebound to a bot's PR at the same head") {
              number = 13;
              world.prHeads.set(13, {
                headRefName: "renovate/deps",
                headRefOid: pr.head,
                author: { login: "renovate", type: "Bot" },
              });
              yield* pr.tool("pr_unbind").run({});
              yield* pr.tool("pr_bind").run({ repo: "acme/app", number: 13 });
              yield* publishGit(world, yield* store.getThread(pr.threadId), {
                pr: badge({
                  number: 13,
                  url: "https://github.com/acme/app/pull/13",
                  mergeState: "CLEAN",
                  headRefOid: pr.head,
                  baseRefOid: base,
                  checks: "pending",
                }),
              });
            } else {
              run(pr.thread.checkout.path, "checkout", "-q", "--detach", "HEAD~1");
            }
            yield* pr.tool("merge_when_ready").run({});
            const why = yield* waitReal(
              "the merge to wait",
              store
                .getThread(pr.threadId)
                .pipe(
                  Effect.map((t) => t.boundPr?.number === number && t.boundPr.mergeWaiting?.why),
                ),
            );
            expect(why).toContain("Gram doesn't run its own check");
            expect(started).toBe(0);
            expect(pr.merges()).toEqual([]);
          }),
        );
      }).pipe(Effect.scoped),
    );
});

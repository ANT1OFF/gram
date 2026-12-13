// What the merge default may arm, and what keeps a merge from happening without a decision: a hold
// given at spawn, a PR the worker only follows, someone stopping a merge, a state read before it
// changed, and a workspace whose merges ask.
import { describe, expect, it } from "@effect/vitest";
import type { Thread } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { ThreadStore } from "../persistence/thread-store.ts";
import { inServer } from "../orchestration/service-kit.ts";
import { Orchestration } from "../orchestration/service.ts";
import { waitReal } from "../orchestration/test-harness.ts";
import { defaultArmCandidates } from "./merge-default-rules.ts";
import { merges, prOf, workerWithTwoPrs } from "./merge-default-kit.ts";
import { hasGit } from "./test-repo.ts";

const pending = { checks: "pending" as const };

type At = Effect.Success<ReturnType<typeof workerWithTwoPrs>>;

describe("a merge hold given at spawn", () => {
  for (const mergeDefault of ["whenReady", "orchestrator"] as const)
    it.effect.skipIf(!hasGit)(
      `keeps set_auto_merge off the worker's PR (merge default ${mergeDefault})`,
      () =>
        inServer((world) =>
          Effect.gen(function* () {
            const at = yield* workerWithTwoPrs(
              world,
              { mergeDefault, mergeReviewPolicy: "bot" },
              { holdMerge: "waits on independent review" },
            );
            const refused = yield* at.tool("set_auto_merge").run({}).pipe(Effect.flip);
            expect(refused.message).toContain("held its merges from the start");
            expect(world.autoMerges.has("acme/app#12")).toBe(false);
            expect(merges(world)).toEqual([]);
          }),
        ),
    );
});

describe("the merge default and the PRs a worker follows", () => {
  it.effect.skipIf(!hasGit)("arms the worker's own PR, never one from another's branch", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const at = yield* workerWithTwoPrs(world, { mergeDefault: "whenReady" });
        world.prHeads.set(13, { headRefName: "feat/theirs" });
        yield* at.publish(prOf(12, pending), [prOf(13, { ...pending, headRef: "feat/theirs" })]);
        yield* at.armed(12);
        expect(at.intentOn(yield* at.current(), 13)).toBeUndefined();
      }),
    ),
  );

  it("leaves a PR another thread holds, even one parked or archived", () => {
    const worker = {
      id: "w",
      parked: false,
      workspaceId: "ws",
      spawnedBy: { threadId: "o", feature: "f" },
      checkout: { path: "/w", branch: "feat/f" },
      boundPr: { repo: "acme/app", number: 12, monitor: false },
    } as unknown as Thread;
    const holder = {
      id: "a",
      parked: true,
      boundPr: {
        repo: "acme/app",
        number: 12,
        monitor: false,
        mergeWhenReady: { method: "squash", allowedBy: "autonomy", hold: "review", setAt: 0 },
      },
    } as unknown as Thread;
    const state = { pr: prOf(12, { headRef: "feat/f" }) };
    expect(defaultArmCandidates(worker, state, [worker])).toHaveLength(1);
    expect(defaultArmCandidates(worker, state, [worker, holder])).toEqual([]);
  });
});

describe("a merge someone stopped", () => {
  it.effect.skipIf(!hasGit)(
    "stays stopped when the default comes on later, however its intent was armed",
    () =>
      inServer((world) =>
        Effect.gen(function* () {
          const at = yield* workerWithTwoPrs(world, { mergeDefault: "orchestrator" });
          yield* at.tool("merge_when_ready").run({ pr: 12 });
          const orchestration = yield* Orchestration;
          const { charter } = yield* (yield* ThreadStore).getWorkspace(at.thread.workspaceId!);
          yield* orchestration.setCharter(at.thread.workspaceId!, {
            ...charter,
            mergeDefault: "whenReady",
          });
          yield* at.tool("merge_when_ready").run({ pr: 12, enabled: false });
          expect((yield* at.current()).mergeDeclined).toEqual([{ repo: "acme/app", number: 12 }]);
          // #13 armed shows the default ran over this state, and it left #12 alone.
          yield* at.publish(prOf(12, pending), [prOf(13, pending)]);
          yield* at.armed(13);
          expect(at.intentOn(yield* at.current(), 12)).toBeUndefined();
          // Arming it again on purpose takes it off the list.
          yield* at.tool("merge_when_ready").run({ pr: 12 });
          expect((yield* at.current()).mergeDeclined).toBeUndefined();
        }),
      ),
  );
});

const armByDefault = (at: At, pr: number) =>
  at.registry
    .unasked(at.thread.id, "orchestrator", "mergeDefault")
    .find((t) => t.descriptor.name === "merge_when_ready")!
    .run({ threadId: at.worker.thread.id, pr: `acme/app#${pr}` })
    .pipe(Effect.flip);

describe("the merge default's arming write", () => {
  it.effect.skipIf(!hasGit)("arms nothing once the workspace stops merging when ready", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const at = yield* workerWithTwoPrs(world, { mergeDefault: "orchestrator" });
        yield* at.publish(prOf(12, pending), []);
        const refused = yield* armByDefault(at, 12);
        expect(refused.message).toContain("no longer merges when ready");
        expect(at.intentOn(yield* at.current(), 12)).toBeUndefined();
      }),
    ),
  );

  it.effect.skipIf(!hasGit)("never replaces the PR the worker binds, nor arms a draft", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const at = yield* workerWithTwoPrs(world, { mergeDefault: "whenReady" });
        yield* at.publish(prOf(12, { ...pending, isDraft: true }), []);
        expect((yield* armByDefault(at, 12)).message).toContain("out of draft");
        // #14 was a candidate once, and is followed no longer: arming it would rebind the worker.
        yield* armByDefault(at, 14);
        const now = yield* at.current();
        expect(now.boundPr?.number).toBe(12);
        expect(at.intentOn(now, 12)).toBeUndefined();
        expect(at.intentOn(now, 14)).toBeUndefined();
      }),
    ),
  );
});

describe("a workspace whose merges ask", () => {
  for (const who of ["worker", "orchestrator"] as const)
    it.effect.skipIf(!hasGit)(`asks the user for the ${who}'s merge at full autonomy`, () =>
      inServer((world) =>
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const at = yield* workerWithTwoPrs(world, { mergeDefault: "ask" });
          const asker = who === "worker" ? at.worker.thread.id : at.thread.id;
          const tool = at.registry
            .forTransport(asker, who === "worker" ? "worker" : "orchestrator")
            .find((t) => t.descriptor.name === "merge_when_ready")!;
          const call = yield* Effect.forkScoped(
            tool.run(who === "worker" ? { pr: 12 } : { threadId: at.worker.thread.id, pr: 12 }),
          );
          const asked = yield* waitReal(
            "a card for the merge",
            store.listRequests(asker).pipe(Effect.map((requests) => requests[0])),
          );
          expect(asked.kind).toBe("approval");
          expect(at.intentOn(yield* at.current(), 12)).toBeUndefined();
          yield* Fiber.interrupt(call);
        }),
      ),
    );
});

// The app's merge button (`pr.merge`) keeps its decision on the pull request: `dispatched` before
// gh is called, kept when gh fails, and `declined` by the host when its policy refuses. Invented
// repository and fake gh actions: no GitHub, CLI account or real merge.
import { afterAll, describe, expect, it } from "@effect/vitest";
import { initialBabysitState } from "@gram/contracts";
import { Pr, PrActionError } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { DecisionHook } from "../embedding/decision-hook.ts";
import { ActingPerson } from "../embedding/person.ts";
import { SqlClient } from "../platform/unstable.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { prHandlers } from "../rpc/handlers/pr.ts";
import { makeRuntimeTestLayer, waitFor } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { gitPlatformTest } from "./platform.ts";
import { PrActions } from "./pr-actions.ts";
import { GitStatePublisherLive } from "./publisher.ts";
import { hasGit, makeRepo, removeDir, tempDir } from "./test-repo.ts";

const merges: Array<string> = [];
/** Runs as each merge is dispatched, before the fake GitHub answers. */
let atDispatch: (repo: string, number: number) => Effect.Effect<void> = () => Effect.void;

const FakeActions = Layer.succeed(PrActions, {
  merge: (_workTree, repo, number, strategy) =>
    atDispatch(repo, number)
      .pipe(Effect.andThen(Effect.sync(() => void merges.push(`${repo}#${number}`))))
      .pipe(
        Effect.andThen(
          strategy === "merge"
            ? Effect.fail(new PrActionError({ message: "gh pr merge timed out" }))
            : Effect.void,
        ),
      ),
  merged: () => Effect.succeed(true),
  setDraft: () => Effect.void,
  close: () => Effect.void,
  reopen: () => Effect.void,
  updateBranch: () => Effect.void,
  mergeSettings: () => Effect.succeed({ strategies: ["squash", "merge"], autoMerge: true }),
});

const QuietPr = Layer.succeed(Pr, {
  status: () => Effect.succeed(undefined),
  checks: () => Effect.succeed([]),
  prime: () => Effect.void,
  seenChecks: () => Effect.succeed(undefined),
  detail: () => Effect.succeed({ available: false }),
});

const TestLayer = GitStatePublisherLive.pipe(
  Layer.provideMerge(makeRuntimeTestLayer()),
  Layer.provideMerge(gitPlatformTest({ pr: QuietPr, prActions: FakeActions })),
);

const refusingHost = {
  enabled: Effect.succeed(true),
  decide: () =>
    Effect.succeed({ id: "d1", decision: "refuse" as const, reason: "Merges are frozen." }),
};

describe.skipIf(!hasGit)("pr.merge's decisions", () => {
  const dirs: Array<string> = [];
  afterAll(() => {
    for (const dir of dirs) removeDir(dir);
  });

  const bound = (number: number, babysit = false) =>
    Effect.gen(function* () {
      const dir = tempDir();
      dirs.push(dir);
      const repo = makeRepo(dir);
      const runtimes = yield* ThreadRuntimes;
      const thread = yield* runtimes.create({
        projectRoot: repo,
        checkout: { kind: "main", path: repo },
      });
      yield* runtimes.updateThread(thread.id, (t) => ({
        ...t,
        boundPr: { repo: "acme/web", number, monitor: babysit },
        ...(babysit ? { babysit: initialBabysitState(Date.now()) } : {}),
      }));
      return thread.id;
    });

  it.live("is dispatched before gh runs, and kept when gh fails", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const handlers = yield* prHandlers;
      const threadId = yield* bound(12);
      const seen: Array<string | undefined> = [];
      atDispatch = (repo, number) =>
        store
          .prMergeDecision({ repo, number })
          .pipe(Effect.map((row) => void seen.push(row?.kind)));
      yield* handlers["pr.merge"]({ threadId, strategy: "squash" });
      expect(seen).toEqual(["dispatched"]);
      expect(yield* store.prMergeDecision({ repo: "acme/web", number: 12 })).toMatchObject({
        kind: "dispatched",
        actor: "user",
        owner: threadId,
      });
      const auto = yield* bound(16);
      yield* handlers["pr.merge"]({ threadId: auto, strategy: "squash", auto: true });
      expect(seen).toEqual(["dispatched", "dispatched"]);
      expect(merges).toContain("acme/web#16");
      atDispatch = () => Effect.void;
      const failing = yield* bound(13);
      yield* handlers["pr.merge"]({ threadId: failing, strategy: "merge" }).pipe(Effect.flip);
      expect(merges).toContain("acme/web#13");
      expect(yield* store.prMergeDecision({ repo: "acme/web", number: 13 })).toMatchObject({
        kind: "dispatched",
      });
      // Refused before the guard (auto-merge while babysitting): nothing is decided.
      const babysat = yield* bound(14, true);
      yield* handlers["pr.merge"]({ threadId: babysat, strategy: "squash", auto: true }).pipe(
        Effect.flip,
      );
      expect(yield* store.prMergeDecision({ repo: "acme/web", number: 14 })).toBeUndefined();
    }).pipe(Effect.provide(TestLayer)),
  );

  it.live("one Gram can't record isn't sent, and says why", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const sql = yield* SqlClient.SqlClient;
      const handlers = yield* prHandlers;
      const threadId = yield* bound(17);
      yield* sql`CREATE TRIGGER refuse BEFORE INSERT ON pr_merge_decisions
        BEGIN SELECT RAISE(ABORT, 'invented failure'); END`;
      const refused = yield* handlers["pr.merge"]({ threadId, strategy: "squash" }).pipe(
        Effect.flip,
      );
      expect(refused.message).toContain("Nothing was sent to GitHub");
      expect(refused.message).toContain("invented failure");
      expect(merges).not.toContain("acme/web#17");
      // With a host, it isn't even asked: its exchange is reserved on the record first.
      let asked = 0;
      const counted = {
        ...refusingHost,
        decide: () => Effect.suspend(() => (asked++, refusingHost.decide())),
      };
      const hosted = yield* prHandlers.pipe(Effect.provideService(DecisionHook, counted));
      const unasked = yield* hosted["pr.merge"]({ threadId, strategy: "squash" }).pipe(Effect.flip);
      expect(unasked.message).toContain("Gram didn't ask the host's policy about pr.merge");
      expect(unasked.message).toContain("invented failure");
      expect(asked).toBe(0);
      expect(merges).not.toContain("acme/web#17");
      yield* sql`DROP TRIGGER refuse`;
      expect(yield* store.prMergeDecision({ repo: "acme/web", number: 17 })).toBeUndefined();
    }).pipe(Effect.provide(TestLayer)),
  );

  it.live("is declined by the host when its policy refuses, and gh never runs", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const handlers = yield* prHandlers.pipe(Effect.provideService(DecisionHook, refusingHost));
      const threadId = yield* bound(15);
      const refused = yield* handlers["pr.merge"]({ threadId, strategy: "squash" }).pipe(
        Effect.flip,
      );
      expect(refused.message).toContain("Merges are frozen.");
      expect(merges).not.toContain("acme/web#15");
      expect(yield* store.prMergeDecision({ repo: "acme/web", number: 15 })).toMatchObject({
        kind: "declined",
        actor: "host",
        owner: threadId,
      });
    }).pipe(Effect.provide(TestLayer)),
  );

  it.live("a host refusal while a merge of it is launched says that merge may still land", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const handlers = yield* prHandlers.pipe(Effect.provideService(DecisionHook, refusingHost));
      const threadId = yield* bound(19);
      yield* store.putMergeFence({
        key: "acme/web#main",
        moved: [],
        pending: { pr: { repo: "acme/web", number: 19 }, threadId, head: "h", at: 1 },
      });
      const refused = yield* handlers["pr.merge"]({ threadId, strategy: "squash" }).pipe(
        Effect.flip,
      );
      expect(refused.message).toContain("Merges are frozen.");
      expect(refused.message).toContain("acme/web#19 had already been launched");
      expect(yield* store.prMergeDecision({ repo: "acme/web", number: 19 })).toMatchObject({
        kind: "declined",
        actor: "host",
      });
    }).pipe(Effect.provide(TestLayer)),
  );

  it.live("a person's rejection the host asks again after is kept until the merge is sent", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const runtimes = yield* ThreadRuntimes;
      let asked = 0;
      const askingTwice = {
        enabled: Effect.succeed(true),
        decide: () =>
          Effect.sync(() => {
            asked++;
            return {
              id: `d${asked}`,
              decision: asked <= 2 ? ("ask" as const) : ("allow" as const),
            };
          }),
      };
      const handlers = yield* prHandlers.pipe(Effect.provideService(DecisionHook, askingTwice));
      const threadId = yield* bound(18);
      const call = yield* Effect.forkScoped(
        Effect.exit(handlers["pr.merge"]({ threadId, strategy: "squash" })),
      );
      const answer = (decision: "allow" | "deny") =>
        waitFor("the host's card", store.listRequests(threadId).pipe(Effect.map(([r]) => r))).pipe(
          Effect.flatMap((card) =>
            runtimes.respond(threadId, card.id, { kind: "approval", decision, scope: "once" }),
          ),
          Effect.provideService(ActingPerson, "member-2"),
        );
      yield* answer("deny");
      expect(
        yield* waitFor(
          "the rejection kept",
          store.prMergeDecision({ repo: "acme/web", number: 18 }),
        ),
      ).toMatchObject({ kind: "declined", actor: "host", owner: threadId });
      expect(merges).not.toContain("acme/web#18");
      yield* answer("allow");
      expect((yield* Fiber.join(call))._tag).toBe("Success");
      expect(merges).toContain("acme/web#18");
      expect(yield* store.prMergeDecision({ repo: "acme/web", number: 18 })).toMatchObject({
        kind: "dispatched",
      });
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );
});

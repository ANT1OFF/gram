// The merge default: in a workspace at full autonomy that merges when ready, Gram arms
// merge_when_ready on a worker's open, non-draft pull request through the tool itself, and only
// where the tool would arm it without asking the user.
import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_CHARTER,
  mergesWhenReadyByDefault,
  type OrchestratorCharter,
  type PrStatus,
  type Thread,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ready } from "../app-tools/pr-tools-kit.ts";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import {
  atAutonomy,
  completeTurn,
  makeWorld,
  openOrchestrator,
  publishGit,
  spawn,
  waitReal,
  withServer,
  type World,
} from "../orchestration/test-harness.ts";
import { hasGit } from "./test-repo.ts";
import { defaultArmCandidates, MergeDefaultLive } from "./merge-default.ts";

const intentOn = (of: Thread, number: number) =>
  [of.boundPr, ...(of.extraPrs ?? [])].find((pr) => pr?.number === number)?.mergeWhenReady;

const prOf = (number: number, overrides: Partial<PrStatus> = {}) =>
  ready({ number, url: `https://github.com/acme/app/pull/${number}`, ...overrides });

/**
 * A worker at full autonomy in a workspace whose charter has `charter` on top, following acme/app#12
 * as its main PR and #13 beside it, with the merge default running.
 */
const workerWithTwoPrs = (
  world: World,
  charter: Partial<OrchestratorCharter>,
  spawnWith: Record<string, unknown> = {},
) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const registry = yield* AppToolRegistry;
    const { session, thread } = yield* openOrchestrator(world);
    const worker = yield* spawn(session, { feature: "merge-default", ...spawnWith });
    yield* completeTurn(worker.session);
    yield* atAutonomy(thread, "full", charter);
    const branch = worker.thread.checkout.branch!;
    for (const number of [12, 13, 14]) world.prHeads.set(number, { headRefName: branch });
    const tool = (name: string) =>
      registry.forTransport(worker.thread.id, "worker").find((t) => t.descriptor.name === name)!;
    yield* tool("pr_bind").run({ repo: "acme/app", number: 12 });
    yield* tool("pr_bind").run({ repo: "acme/app", number: 13, add: true });
    yield* Layer.build(MergeDefaultLive);
    const current = () => store.getThread(worker.thread.id);
    const publish = (main: PrStatus, extras: ReadonlyArray<PrStatus>) =>
      Effect.gen(function* () {
        yield* publishGit(world, yield* current(), { pr: main, extraPrs: [...extras] });
      });
    const armed = (number: number) =>
      waitReal(
        `acme/app#${number} armed by the merge default`,
        current().pipe(Effect.map((now) => intentOn(now, number))),
      );
    return { thread, worker, tool, current, intentOn, publish, armed, store };
  });

const merges = (world: World) => world.ghCalls.filter((call) => call[2] === "merge");

describe("the merge default", () => {
  it.effect.skipIf(!hasGit)(
    "arms a worker's open PR as its orchestrator, with no card, and remembers it did",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const at = yield* workerWithTwoPrs(world, { mergeDefault: "whenReady" });
            yield* at.publish(prOf(12, { checks: "pending" }), [prOf(13, { checks: "pending" })]);
            expect(yield* at.armed(12)).toMatchObject({ allowedBy: "autonomy" });
            expect(yield* at.armed(13)).toMatchObject({ allowedBy: "autonomy" });
            expect((yield* at.current()).armedByDefault).toEqual([
              { repo: "acme/app", number: 12 },
              { repo: "acme/app", number: 13 },
            ]);
            expect(yield* at.store.listRequests(at.thread.id)).toEqual([]);
            expect(yield* at.store.listRequests(at.worker.thread.id)).toEqual([]);
          }),
        );
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(!hasGit)("never arms again a PR whose intent was dropped", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const at = yield* workerWithTwoPrs(world, { mergeDefault: "whenReady" });
          const pending = { checks: "pending" as const };
          yield* at.publish(prOf(12, pending), []);
          yield* at.armed(12);
          yield* at.tool("merge_when_ready").run({ pr: 12, enabled: false });
          expect(at.intentOn(yield* at.current(), 12)).toBeUndefined();
          // A later state, with #13 to arm, shows the default ran again and left #12 alone.
          yield* at.publish(prOf(12, { ...pending, headRefOid: "h2" }), [prOf(13, pending)]);
          yield* at.armed(13);
          expect(at.intentOn(yield* at.current(), 12)).toBeUndefined();
        }),
      );
    }).pipe(Effect.scoped),
  );

  for (const [what, head] of [
    ["a fork's", { fork: true }],
    ["someone else's", { author: { login: "someone-else" } }],
  ] as const)
    it.effect.skipIf(!hasGit)(`leaves ${what} PR unarmed and asks no one`, () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const at = yield* workerWithTwoPrs(world, { mergeDefault: "whenReady" });
            const branch = at.worker.thread.checkout.branch!;
            world.prHeads.set(12, { headRefName: branch, ...head });
            const pending = { checks: "pending" as const };
            // #12 is tried first; #13 armed means the default is past it.
            yield* at.publish(prOf(12, pending), [prOf(13, pending)]);
            yield* at.armed(13);
            expect(at.intentOn(yield* at.current(), 12)).toBeUndefined();
            expect(yield* at.store.listRequests(at.thread.id)).toEqual([]);
            expect(yield* at.store.listRequests(at.worker.thread.id)).toEqual([]);
          }),
        );
      }).pipe(Effect.scoped),
    );

  it.effect.skipIf(!hasGit)(
    "arms a worker spawned with a merge hold held for it, by the orchestrator, and never merges",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const at = yield* workerWithTwoPrs(
              world,
              { mergeDefault: "whenReady" },
              { holdMerge: "waits on independent review" },
            );
            yield* at.publish(prOf(12), []);
            expect(yield* at.armed(12)).toMatchObject({
              hold: "waits on independent review",
              heldBy: "orchestrator",
            });
            expect(merges(world)).toEqual([]);
          }),
        );
      }).pipe(Effect.scoped),
  );
});

describe("a merge hold given at spawn", () => {
  it.effect.skipIf(!hasGit)(
    "holds the worker's own first arming, as its orchestrator's hold, in a workspace that doesn't merge by default",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const at = yield* workerWithTwoPrs(
              world,
              {},
              { holdMerge: "waits on independent review" },
            );
            yield* at.tool("merge_when_ready").run({ pr: 12 });
            expect(at.intentOn(yield* at.current(), 12)).toMatchObject({
              hold: "waits on independent review",
              heldBy: "orchestrator",
            });
            expect(at.intentOn(yield* at.current(), 12)?.holdWaitsOn).toBeUndefined();
            const lifted = yield* at
              .tool("merge_when_ready")
              .run({ pr: 13, release: true })
              .pipe(Effect.flip);
            expect(lifted.message).toContain("only it can lift");
          }),
        );
      }).pipe(Effect.scoped),
  );
});

describe("whether a workspace merges when ready", () => {
  it.each([
    ["an existing workspace that never chose", { autonomy: "full" as const }, false],
    [
      "below full autonomy",
      { autonomy: "publish" as const, mergeDefault: "whenReady" as const },
      false,
    ],
    [
      "the orchestrator deciding",
      { autonomy: "full" as const, mergeDefault: "orchestrator" as const },
      false,
    ],
    [
      "full autonomy, merging when ready",
      { autonomy: "full" as const, mergeDefault: "whenReady" as const },
      true,
    ],
  ])("%s: %s", (_, charter, expected) => {
    expect(mergesWhenReadyByDefault({ ...DEFAULT_CHARTER, ...charter })).toBe(expected);
  });
});

describe("the PRs the merge default would arm", () => {
  const worker = {
    id: "w",
    parked: false,
    workspaceId: "ws",
    spawnedBy: { threadId: "o", feature: "f" },
    boundPr: { repo: "acme/app", number: 12, monitor: false },
  } as unknown as Thread;

  it("are a worker's open, non-draft PRs with no intent it wasn't armed on before", () => {
    const state = {
      pr: prOf(12),
      extraPrs: [prOf(13, { isDraft: true }), prOf(14, { state: "MERGED" })],
    };
    expect(defaultArmCandidates(worker, state).map(({ pr }) => pr.number)).toEqual([12]);
    const armedBefore = { ...worker, armedByDefault: [{ repo: "ACME/app", number: 12 }] };
    expect(defaultArmCandidates(armedBefore, state)).toEqual([]);
  });

  it("are none for a thread that isn't a live worker", () => {
    const state = { pr: prOf(12) };
    expect(defaultArmCandidates({ ...worker, parked: true }, state)).toEqual([]);
    const { spawnedBy: _, ...plain } = worker;
    expect(defaultArmCandidates(plain as Thread, state)).toEqual([]);
  });
});

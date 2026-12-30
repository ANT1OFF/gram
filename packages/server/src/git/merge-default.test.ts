import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { WithdrawalRefreshLive } from "../orchestration/service/withdrawals.ts";
import { join } from "node:path";
import { EventHub } from "../events/event-hub.ts";
import { Orchestration } from "../orchestration/service.ts";
import * as Fiber from "effect/Fiber";
import { prCreateHandlers } from "../rpc/handlers/pr-create.ts";
import { GitRefresh } from "./platform.ts";
import { DecisionHook } from "../embedding/decision-hook.ts";
import { listedToolInput, toolInputSchema } from "../app-tools/http-mcp.ts";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { armedWorkerBadge } from "../app-tools/pr-tools-kit.ts";
import {
  atAutonomy,
  completeTurn,
  makeWorld,
  openOrchestrator,
  spawn,
  withServer,
  publishGit,
  waitReal,
} from "../orchestration/test-harness.ts";
import { fakeGh } from "../orchestration/test-gh.ts";
import { creationScope } from "../persistence/pr-creations.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { SqlClient } from "../platform/unstable.ts";
import * as Layer from "effect/Layer";

import { MergeDefaultLive, observeDefault, liveCreation } from "./merge-default.ts";
import { mergeWorld } from "./test-merge-world.ts";
import { hasGit } from "./test-repo.ts";

const pr = { repo: "acme/app", number: 12 };
const url = "https://github.com/acme/app/pull/12";
const badge = armedWorkerBadge(false);
const create = (world: Effect.Success<typeof makeWorld>, on: boolean, holdMerge?: string) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const root = yield* openOrchestrator(world);
    const worker = yield* spawn(root.session, {
      feature: "example",
      ...(holdMerge ? { holdMerge } : {}),
    });
    yield* completeTurn(worker.session);
    yield* atAutonomy(root.thread, "full", on ? { mergeDefault: "whenReady" } : {});
    const id = worker.thread.id;
    const created = yield* store.updateThread(id, (t) => ({
      ...t,
      checkout: { ...t.checkout, branchMade: true },
    }));
    const scope = creationScope(created)!;
    world.prHeads.set(12, { headRefName: scope.branch });
    const handlers = yield* prCreateHandlers.pipe(
      Effect.provide(GitRefresh.layer),
      Effect.provide(fakeGh(world)),
    );
    yield* handlers["pr.create"]({
      threadId: id,
      title: "Change",
      body: "",
      base: "main",
      draft: false,
    });
    return { root: { workspaceId: root.workspaceId, thread: root.thread }, id, scope };
  });

const load = (
  world: Effect.Success<typeof makeWorld>,
  data: Effect.Success<ReturnType<typeof create>>,
) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const sql = yield* SqlClient.SqlClient;
    const get = () => store.getThread(data.id);
    const thread = yield* get();
    expect(thread.boundPr).toMatchObject(pr);
    const observe = () => observeDefault(thread, badge).pipe(Effect.provide(fakeGh(world)));
    return { ...data, store, sql, thread, get, observe };
  });

const fixture = (world: Effect.Success<typeof makeWorld>, on: boolean, holdMerge?: string) =>
  create(world, on, holdMerge).pipe(Effect.flatMap((data) => load(world, data)));

// The guard cases only read the saved PR and checkout. Session changes, notices and
// cross-process cases below exercise the running session and use the live fixture instead.
const pendingDefault = mergeWorld((world) =>
  Effect.gen(function* () {
    const data = yield* create(world, true);
    // A restart must not be what binds the PR. Check both sides of the checkpoint.
    yield* load(world, data);
    return data;
  }),
);

it.effect.skipIf(!hasGit)(
  "a matching 1.58 receipt cannot be promoted by a new writer or consumed by the observer",
  () =>
    Effect.gen(function* () {
      const { world, data } = yield* pendingDefault;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { sql, store, scope, observe, get } = yield* load(world, data);
          const [proof] = yield* sql<{
            started: number;
          }>`SELECT started_at AS started FROM pr_creations WHERE number=12 AND default_attempt='pending'`;
          expect(proof).toBeDefined();
          yield* sql`UPDATE pr_creations SET default_attempt=NULL WHERE number=12`;
          yield* store.recordPrCreation(
            scope,
            { ...pr, url },
            proof!.started,
            yield* store.defaultPeriod(scope.workspace),
          );
          const calls = world.ghCalls.length;
          yield* observe();
          expect(world.ghCalls).toHaveLength(calls);
          expect((yield* get()).boundPr?.mergeWhenReady).toBeUndefined();
          expect(yield* store.prMergeDecision(pr)).toBeUndefined();
          expect(yield* sql`SELECT default_attempt FROM pr_creations`).toEqual([
            { default_attempt: null },
          ]);
        }),
      );
    }).pipe(Effect.scoped),
);

it.effect.skipIf(!hasGit)(
  "off leaves the exact worker and decision bytes alone and makes no GitHub calls, even on later opt-in",
  () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { sql, store, root, id, observe } = yield* fixture(world, false);
          const spawnTool = (yield* AppToolRegistry)
            .forTransport(root.thread.id, "orchestrator")
            .find((t) => t.descriptor.name === "spawn_worker")!;
          const full = toolInputSchema(spawnTool);
          expect(listedToolInput(spawnTool, true).properties).toHaveProperty("holdMerge");
          const { holdMerge: _, ...properties } = full.properties!;
          expect(JSON.stringify(listedToolInput(spawnTool, false))).toBe(
            JSON.stringify({ ...full, properties }),
          );
          const bytes = sql`SELECT thread_json FROM threads WHERE id=${id}`;
          const before = yield* bytes;
          const calls = world.ghCalls.length;
          yield* observe();
          expect(yield* bytes).toEqual(before);
          expect(yield* store.prMergeDecision(pr)).toBeUndefined();
          expect(world.ghCalls).toHaveLength(calls);
          const ws = yield* store.getWorkspace(root.workspaceId);
          yield* store.putWorkspace({
            ...ws,
            charter: { ...ws.charter, mergeDefault: "whenReady" },
          });
          yield* observe();
          expect(yield* bytes).toEqual(before);
          expect(yield* store.prMergeDecision(pr)).toBeUndefined();
          expect(world.ghCalls).toHaveLength(calls);
        }),
      );
    }).pipe(Effect.scoped),
);

it.effect.skipIf(!hasGit)(
  "arms a proven main once and publishes the same authorization as its decision",
  () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { store, id, get, observe, thread } = yield* fixture(world, true);
          yield* Layer.build(MergeDefaultLive.pipe(Layer.provide(fakeGh(world))));
          yield* publishGit(world, thread, { pr: badge });
          yield* waitReal(
            "automatic arm",
            get().pipe(Effect.map((t) => t.boundPr?.mergeWhenReady)),
          );
          const intent = (yield* get()).boundPr?.mergeWhenReady;
          expect(intent).toMatchObject({
            allowedBy: "autonomy",
            defaultAuthorization: expect.any(String),
          });
          expect(yield* store.prMergeDecision(pr)).toMatchObject({
            kind: "defaultArmed",
            owner: id,
            authorization: intent?.defaultAuthorization,
          });
          const calls = world.ghCalls.length;
          yield* observe();
          expect(world.ghCalls).toHaveLength(calls);
        }),
      );
    }).pipe(Effect.scoped),
);

it("requires explicit matching live identity, draft, fork, state and timestamps", () => {
  const createdAt = "2026-01-02T00:00:00Z";
  const start = Date.parse(createdAt);
  const good = {
    ...pr,
    url,
    headRefName: "topic",
    headRepositoryOwner: { login: "acme" },
    headRepository: { name: "app" },
    headRefOid: "h1",
    baseRefName: "main",
    state: "OPEN",
    isDraft: false,
    isCrossRepository: false,
    createdAt,
    updatedAt: createdAt,
  };
  const check = (view: object) =>
    liveCreation(JSON.stringify(view), pr, "topic", "h1", start, start + 500);
  expect(check(good)).toBeDefined();
  for (const key of Object.keys(good).filter((k) => k !== "repo"))
    expect(check({ ...good, [key]: undefined }), key).toBeUndefined();
  for (const diff of [
    { number: 13 },
    { url: url + "0" },
    { url: url.replace("github.com", "example.org") },
    { url: url.replace("acme", "other") },
    { headRefName: "other" },
    { headRepository: { name: "another" } },
    { headRepositoryOwner: { login: "fork" } },
    { headRefOid: "h2" },
    { state: "CLOSED" },
    { isDraft: true },
    { isCrossRepository: true },
    { createdAt: "2026-02-31T00:00:00Z" },
    { updatedAt: "2025-01-01T00:00:00Z" },
  ])
    expect(check({ ...good, ...diff })).toBeUndefined();
});

for (const change of [
  "reader",
  "park",
  "setting",
  "cycle",
  "remove",
  "replace",
  "extra",
  "stop",
  "shared",
  "receipt",
  "pause",
  "barrier",
  "ownership",
  "untrusted",
  "branchMade",
  "clone",
  "projectIdentity",
]) {
  it.effect.skipIf(!hasGit)(`rechecks ${change} after live lookup and never retries`, () =>
    Effect.gen(function* () {
      const { world, data } = yield* pendingDefault;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { store, sql, root, id, get, observe, scope } = yield* load(world, data);
          const ws = yield* store.getWorkspace(root.workspaceId);
          let ran = false;
          world.prHeadRead = Effect.gen(function* () {
            if (ran) return;
            ran = true;
            switch (change) {
              case "reader":
                yield* sql`UPDATE threads SET thread_json=json_set(thread_json,'$.readableBy','elsewhere') WHERE id=${id}`;
                break;
              case "park":
                yield* store.updateThread(id, (t) => ({ ...t, parked: true }));
                break;
              case "cycle":
              case "setting":
                yield* store.putWorkspace({
                  ...ws,
                  charter: { ...ws.charter, mergeDefault: "orchestrator" },
                });
                if (change === "cycle") yield* store.putWorkspace(ws);
                break;
              case "pause":
                yield* store.putWorkspace({ ...ws, pausedFeatures: ["example"] });
                break;
              case "stop":
                yield* store.recordPrMergeDecision({ ...pr, kind: "stopped", actor: "user" });
                break;
              case "extra":
                yield* sql`UPDATE threads SET thread_json=json_set(thread_json,'$.extraPrs',json(${JSON.stringify([{ ...pr, monitor: false }])})) WHERE id=${id}`;
                break;
              case "shared":
                yield* store.updateThread(root.thread.id, (t) => ({
                  ...t,
                  checkout: { ...t.checkout, branch: scope.branch },
                }));
                break;
              case "receipt":
                yield* sql`UPDATE pr_creations SET worker='different'`;
                break;
              case "barrier":
                yield* sql`INSERT INTO pr_merge_decision_marks(key,at) VALUES ('uncertain',1)`;
                break;
              case "untrusted":
                yield* store.updateThread(id, (t) => ({
                  ...t,
                  checkout: { ...t.checkout, untrusted: true },
                }));
                break;
              case "branchMade":
                yield* store.updateThread(id, (t) => {
                  const { branchMade: _, ...checkout } = t.checkout;
                  return { ...t, checkout };
                });
                break;
              case "clone":
                yield* store.updateThread(id, (t) => ({
                  ...t,
                  checkout: { ...t.checkout, cloneIdentity: "unknown" },
                }));
                break;
              case "projectIdentity":
                yield* sql`UPDATE projects SET origin_identity=NULL WHERE id=${scope.project}`;
                break;
              case "ownership":
                world.prHeads.set(12, { headRefName: scope.branch, author: { login: "another" } });
                break;
              case "remove":
                yield* store.updateThread(id, ({ boundPr, ...rest }) => ({
                  ...rest,
                  extraPrs: [boundPr!],
                }));
                break;
              case "replace":
                yield* store.updateThread(id, (t) => ({
                  ...t,
                  boundPr: { ...t.boundPr!, number: 14 },
                  extraPrs: [t.boundPr!],
                }));
                break;
            }
          }).pipe(Effect.orDie);
          yield* observe();
          expect(ran).toBe(true);
          expect((yield* get()).boundPr?.mergeWhenReady).toBeUndefined();
          expect((yield* store.prMergeDecision(pr))?.kind).toBe(
            change === "stop" ? "stopped" : undefined,
          );
          yield* store.putWorkspace(ws);
          const calls = world.ghCalls.length;
          yield* observe();
          expect(world.ghCalls).toHaveLength(calls);
        }),
      );
    }).pipe(Effect.scoped),
  );
}

for (const decision of ["ask", "refuse"] as const)
  it.effect.skipIf(!hasGit)(`host ${decision} never raises a card or arms the PR`, () =>
    Effect.gen(function* () {
      const { world, data } = yield* pendingDefault;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { store, sql, get, observe } = yield* load(world, data);
          const result = yield* observe().pipe(
            Effect.provideService(DecisionHook, {
              enabled: Effect.succeed(true),
              decide: () => Effect.succeed({ id: "test", decision, reason: "review" }),
            }),
            Effect.flip,
          );
          expect(result._tag).toBe("ActionRefused");
          expect(yield* sql`SELECT * FROM pending_requests`).toEqual([]);
          expect((yield* get()).boundPr?.mergeWhenReady).toBeUndefined();
          expect((yield* store.prMergeDecision(pr))?.kind).toBe(
            decision === "ask" ? "uncertain" : "declined",
          );
        }),
      );
    }).pipe(Effect.scoped),
  );

it.effect.skipIf(!hasGit)(
  "spawn hold blocks defaults and GitHub auto-merge and survives a worker arm",
  () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { get, id, observe } = yield* fixture(world, true, "review first");
          yield* observe();
          expect((yield* get()).boundPr?.mergeWhenReady).toBeUndefined();
          const tools = (yield* AppToolRegistry).forTransport(id, "worker");
          const tool = (name: string) => tools.find((t) => t.descriptor.name === name)!;
          expect((yield* tool("set_auto_merge").run({}).pipe(Effect.flip)).message).toContain(
            "review first",
          );
          yield* tool("merge_when_ready").run({});
          expect((yield* get()).boundPr?.mergeWhenReady).toMatchObject({
            hold: "review first",
            heldBy: "orchestrator",
          });
        }),
      );
    }).pipe(Effect.scoped),
);

it.effect.skipIf(!hasGit)("GitHub auto-merge rechecks a spawn hold added after resolution", () =>
  Effect.gen(function* () {
    const { world, data } = yield* pendingDefault;
    yield* withServer(
      world,
      Effect.gen(function* () {
        const { store, id, root, get } = yield* load(world, data);
        yield* store.updateWorkspace(root.workspaceId, (w) => ({
          ...w,
          charter: { ...w.charter, mergeReviewPolicy: "bot" },
        }));
        world.prHeadRead = store
          .updateThread(id, (t) => ({
            ...t,
            spawnedBy: { ...t.spawnedBy!, mergeHold: { reason: "late hold" } },
          }))
          .pipe(Effect.asVoid, Effect.orDie);
        const tools = (yield* AppToolRegistry).forTransport(id, "worker");
        const refusal = yield* tools
          .find((t) => t.descriptor.name === "set_auto_merge")!
          .run({})
          .pipe(Effect.flip);
        expect((yield* get()).spawnedBy?.mergeHold?.reason).toBe("late hold");
        expect(refusal.message).toContain("late hold");
        expect(world.ghCalls.filter((c) => c[2] === "merge")).toEqual([]);
      }),
    );
  }).pipe(Effect.scoped),
);

it.effect.skipIf(!hasGit)("a host delay cannot transfer authorization to another head", () =>
  Effect.gen(function* () {
    const { world, data } = yield* pendingDefault;
    yield* withServer(
      world,
      Effect.gen(function* () {
        const { store, scope, observe } = yield* load(world, data);
        let decided = false;
        yield* observe().pipe(
          Effect.provideService(DecisionHook, {
            enabled: Effect.succeed(true),
            decide: () =>
              Effect.sync(() => {
                decided = true;
                world.prHeads.set(12, { headRefName: scope.branch, headRefOid: "replacement" });
                return { id: "approval", decision: "allow" as const };
              }),
          }),
        );
        expect(decided).toBe(true);
        expect(yield* store.prMergeDecision(pr)).toBeUndefined();
      }),
    );
  }).pipe(Effect.scoped),
);

it.effect.skipIf(!hasGit)("a blocked live read is consumed across restart", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const owner = yield* withServer(
      world,
      Effect.gen(function* () {
        const { thread, observe, store } = yield* fixture(world, true);
        world.prHost = "example.org";
        yield* observe();
        expect(yield* store.prMergeDecision(pr)).toBeUndefined();
        return thread;
      }),
    );
    world.prHost = undefined;
    yield* withServer(
      world,
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const calls = world.ghCalls.length;
        yield* observeDefault(owner, badge).pipe(Effect.provide(fakeGh(world)));
        expect(world.ghCalls).toHaveLength(calls);
        expect((yield* store.getThread(owner.id)).boundPr?.mergeWhenReady).toBeUndefined();
      }),
    );
  }).pipe(Effect.scoped),
);

it.effect.skipIf(!hasGit)(
  "disabling the workspace option inside the launch race blocks the fence",
  () =>
    Effect.gen(function* () {
      const { world, data } = yield* pendingDefault;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { id, store, observe, get, root } = yield* load(world, data);
          yield* observe();
          expect((yield* get()).boundPr?.mergeWhenReady?.defaultAuthorization).toBeDefined();
          const original = store.reserveMergeFence;
          const results: Array<unknown> = [];
          const reservations: Array<unknown> = [];
          store.reserveMergeFence = (...args) =>
            Effect.gen(function* () {
              const authority = store.getThreadWithAuthority(id, args[4] ?? id).pipe(Effect.orDie);
              const before = yield* authority;
              expect(args[3]?.(before.thread, before.context)).toBe(true);
              yield* store
                .updateWorkspace(root.workspaceId, (w) => ({
                  ...w,
                  charter: { ...w.charter, mergeDefault: "orchestrator" },
                }))
                .pipe(Effect.orDie);
              const after = yield* authority;
              results.push(args[3]?.(before.thread, after.context));
              const result = yield* original(...args);
              reservations.push(result);
              return result;
            });
          yield* publishGit(world, yield* store.getThread(id), { pr: armedWorkerBadge(true) });
          yield* waitReal(
            "fence decision",
            Effect.sync(() => reservations.length > 0),
          );
          expect(results).toEqual([false]);
          expect(reservations).toEqual(["stale"]);
          expect(world.ghCalls.filter((c) => c[2] === "merge")).toEqual([]);
        }),
      );
    }).pipe(Effect.scoped),
);

for (const allow of [true, false])
  it.effect.skipIf(!hasGit)(
    `the unasked host exchange is reserved until ${allow ? "allow" : "interruption"}`,
    () =>
      Effect.gen(function* () {
        const { world, data } = yield* pendingDefault;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { store, sql, observe } = yield* load(world, data);
            let reserved = false;
            yield* observe().pipe(
              Effect.provideService(DecisionHook, {
                enabled: Effect.succeed(true),
                decide: () =>
                  Effect.gen(function* () {
                    const rows =
                      yield* sql`SELECT holder_id FROM pr_merge_requests WHERE repo='acme/app' AND number=12`;
                    expect(rows).toEqual([{ holder_id: expect.any(String) }]);
                    reserved = true;
                    if (!allow) return yield* Effect.interrupt;
                    return { id: "allowed", decision: "allow" as const };
                  }).pipe(Effect.orDie),
              }),
              Effect.exit,
              Effect.forkScoped,
              Effect.flatMap(Fiber.await),
            );
            expect(reserved).toBe(true);
            expect(yield* sql`SELECT * FROM pr_merge_requests`).toEqual([]);
            expect((yield* store.prMergeDecision(pr))?.kind).toBe(
              allow ? "defaultArmed" : "uncertain",
            );
          }),
        );
      }).pipe(Effect.scoped),
  );

for (const reason of ["draft", "autonomy"] as const)
  it.effect.skipIf(!hasGit)(
    `a temporary ${reason} pause preserves a pending receipt until ready`,
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { thread, root, sql, observe, get } = yield* fixture(world, true);
            const calls = world.ghCalls.length;
            if (reason === "draft")
              yield* observeDefault(thread, { ...badge, isDraft: true }).pipe(
                Effect.provide(fakeGh(world)),
              );
            else {
              yield* atAutonomy(root.thread, "publish", { mergeDefault: "whenReady" });
              yield* observe();
              yield* atAutonomy(root.thread, "full", { mergeDefault: "whenReady" });
            }
            expect(world.ghCalls).toHaveLength(calls);
            expect(yield* sql`SELECT default_attempt FROM pr_creations`).toEqual([
              { default_attempt: "pending" },
            ]);
            yield* observe();
            expect((yield* get()).boundPr?.mergeWhenReady?.defaultAuthorization).toBeDefined();
          }),
        );
      }).pipe(Effect.scoped),
  );

it.effect.skipIf(!hasGit)(
  "off in another store withdraws drafts and in-flight creations across restart",
  () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const owner = yield* withServer(
        world,
        Effect.gen(function* () {
          const { thread, scope, root, store, sql } = yield* fixture(world, true);
          yield* observeDefault(thread, { ...badge, isDraft: true }).pipe(
            Effect.provide(fakeGh(world)),
          );
          const period = yield* store.defaultPeriod(root.workspaceId);
          expect(period).toBeDefined();
          const ws = yield* store.getWorkspace(root.workspaceId);
          yield* Effect.gen(function* () {
            const other = yield* ThreadStore;
            yield* other.putWorkspace({
              ...ws,
              charter: { ...ws.charter, mergeDefault: "orchestrator" },
            });
            expect(yield* other.defaultPeriod(root.workspaceId)).toBeUndefined();
            yield* other.putWorkspace(ws);
          }).pipe(Effect.provide(ThreadStore.layerSqlite(join(world.dir, "gram.db"))));
          expect(yield* store.defaultPeriod(root.workspaceId)).not.toBe(period);
          yield* store.recordPrCreation(
            scope,
            { ...pr, number: 13, url: url.replace("12", "13") },
            Date.now(),
            period,
          );
          expect(yield* sql`SELECT default_attempt FROM pr_creations`).toEqual([
            { default_attempt: null },
            { default_attempt: null },
          ]);
          return thread;
        }),
      );
      yield* withServer(
        world,
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const calls = world.ghCalls.length;
          yield* observeDefault(owner, badge).pipe(Effect.provide(fakeGh(world)));
          expect(world.ghCalls).toHaveLength(calls);
          expect((yield* store.getThread(owner.id)).boundPr?.mergeWhenReady).toBeUndefined();
        }),
      );
    }).pipe(Effect.scoped),
);

it.effect.skipIf(!hasGit)(
  "off drops an automatic queue entry immediately, publishes it and tells the worker",
  () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { root, id, store, observe, get } = yield* fixture(world, true);
          yield* observe();
          const armed = yield* get();
          expect(armed.boundPr?.mergeWhenReady?.defaultAuthorization).toBeDefined();
          const charter = (yield* store.getWorkspace(root.workspaceId)).charter;
          const orchestration = yield* Orchestration;
          const hub = yield* EventHub;
          const published: number[] = [];
          const publish = hub.publish;
          hub.publish = (event) => {
            if (
              event.type === "thread.upsert" &&
              event.thread.id === id &&
              !event.thread.boundPr?.mergeWhenReady
            )
              published.push(event.thread.revision ?? 0);
            return publish(event);
          };
          yield* orchestration.setCharter(root.workspaceId, {
            ...charter,
            mergeDefault: "orchestrator",
          });
          const dropped = yield* get();
          expect(dropped.boundPr?.mergeWhenReady).toBeUndefined();
          expect(dropped.boundPr?.mergeWaiting).toBeUndefined();
          expect(dropped.revision).toBeGreaterThan(armed.revision!);
          expect(published.some((r) => r > armed.revision!)).toBe(true);
          const invalidated = yield* store.prMergeDecision(pr);
          expect(invalidated).toMatchObject({ kind: "uncertain", actor: "settingOff" });
          expect(invalidated?.authorization).toBeUndefined();
          expect(JSON.stringify(yield* store.listMessages(id))).toContain(
            "removed acme/app#12 from the automatic queue",
          );
          yield* orchestration.setCharter(root.workspaceId, charter);
          yield* observe();
          expect((yield* get()).boundPr?.mergeWhenReady).toBeUndefined();
          const tool = (yield* AppToolRegistry)
            .forTransport(id, "worker")
            .find((t) => t.descriptor.name === "merge_when_ready")!;
          yield* tool.run({ hold: "manual" });
          const manual = (yield* get()).boundPr?.mergeWhenReady;
          expect(manual?.hold).toBe("manual");
          yield* orchestration.setCharter(root.workspaceId, {
            ...charter,
            mergeDefault: "orchestrator",
          });
          expect((yield* get()).boundPr?.mergeWhenReady).toEqual(manual);
          expect((yield* store.prMergeDecision(pr))?.kind).toBe("held");
        }),
      );
    }).pipe(Effect.scoped),
);

it.effect.skipIf(!hasGit)(
  "launch fallback drops and tells when automatic merging is off below full autonomy",
  () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { root, id, store, observe, get } = yield* fixture(world, true);
          yield* observe();
          expect((yield* get()).boundPr?.mergeWhenReady?.defaultAuthorization).toBeDefined();
          yield* store.updateWorkspace(root.workspaceId, (w) => ({
            ...w,
            charter: { ...w.charter, autonomy: "publish" },
          }));
          yield* publishGit(world, yield* get(), { pr: armedWorkerBadge(true) });
          yield* waitReal(
            "automatic drop notice",
            store
              .listMessages(id)
              .pipe(Effect.map((messages) => JSON.stringify(messages).includes("was dropped"))),
          );
          expect(JSON.stringify(yield* store.listMessages(id))).toContain(
            "automatic merging is off",
          );
          expect((yield* get()).boundPr?.mergeWhenReady).toBeUndefined();
        }),
      );
    }).pipe(Effect.scoped),
);

it.effect.skipIf(!hasGit)(
  "off after reservation reports the launch, then the confirmed merge",
  () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { store, id, root, observe, get } = yield* fixture(world, true);
          yield* observe();
          const orchestration = yield* Orchestration;
          const { charter } = yield* store.getWorkspace(root.workspaceId);
          const original = store.reserveMergeFence;
          const reservations: unknown[] = [];
          const messages = store.listMessages(id).pipe(Effect.map((rows) => JSON.stringify(rows)));
          let inFlight = "";
          store.reserveMergeFence = (...args) =>
            Effect.gen(function* () {
              const reserved = yield* original(...args);
              reservations.push(reserved);
              if (reserved === true) {
                yield* orchestration
                  .setCharter(root.workspaceId, { ...charter, mergeDefault: "orchestrator" })
                  .pipe(Effect.orDie);
                inFlight = yield* messages;
                expect((yield* store.prMergeDecision(pr))?.kind).not.toBe("merged");
              }
              return reserved;
            });
          yield* publishGit(world, yield* get(), { pr: armedWorkerBadge(true) });
          yield* waitReal(
            "confirmed merge notice",
            messages.pipe(Effect.map((text) => text.includes("Gram merged acme/app#12"))),
          );
          expect(reservations).toEqual([true]);
          expect(inFlight).toContain("already merging acme/app#12");
          expect(yield* messages).not.toContain("removed acme/app#12");
          expect(world.ghCalls.filter((c) => c[2] === "merge")).toHaveLength(1);
          expect(yield* store.prMergeDecision(pr)).toMatchObject({
            kind: "merged",
            actor: "default",
            owner: id,
          });
        }),
      );
    }).pipe(Effect.scoped),
);

it.live.skipIf(!hasGit)(
  "another process switching off refreshes the board without a new Git event",
  () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { id, root, observe, get } = yield* fixture(world, true);
          yield* observe();
          const armed = yield* get();
          expect(armed.boundPr?.mergeWhenReady?.defaultAuthorization).toBeDefined();
          const hub = yield* EventHub;
          const publish = hub.publish;
          const upserts: number[] = [];
          hub.publish = (event) => {
            if (
              event.type === "thread.upsert" &&
              event.thread.id === id &&
              event.thread.boundPr?.number === pr.number &&
              !event.thread.boundPr.mergeWhenReady
            )
              upserts.push(event.thread.revision ?? 0);
            return publish(event);
          };
          yield* Layer.build(WithdrawalRefreshLive);
          yield* Effect.promise(() =>
            promisify(execFile)(process.execPath, [
              "-e",
              `
        const db=new (require("node:sqlite").DatabaseSync)(process.argv[1]);
        db.exec("PRAGMA busy_timeout=5000");
        const change=db.prepare("UPDATE workspaces SET data=json_set(data,'$.charter.mergeDefault','orchestrator') WHERE id=?").run(process.argv[2]);
        if(change.changes!==1) throw Error("Expected one workspace");
        db.close();
      `,
              join(world.dir, "gram.db"),
              root.workspaceId,
            ]),
          );
          const dropped = yield* get();
          expect(dropped.boundPr?.mergeWhenReady).toBeUndefined();
          expect(dropped.revision).toBeGreaterThan(armed.revision!);
          yield* waitReal(
            "external withdrawal upsert",
            Effect.sync(() => upserts.includes(dropped.revision!)),
          );
          expect(world.ghCalls.filter((c) => c[2] === "merge")).toEqual([]);
        }),
      );
    }).pipe(Effect.scoped),
);

it.effect.skipIf(!hasGit)(
  "off after confirmation but before intent cleanup reports the landed merge",
  () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { store, id, root, observe, sql } = yield* fixture(world, true);
          yield* observe();
          expect((yield* store.prMergeDecision(pr))?.kind).toBe("defaultArmed");
          yield* sql`INSERT INTO pr_merge_landed(repo,number) VALUES('ACME/APP',12)`;
          const { charter } = yield* store.getWorkspace(root.workspaceId);
          yield* (yield* Orchestration).setCharter(root.workspaceId, {
            ...charter,
            mergeDefault: "orchestrator",
          });
          expect(yield* store.prMergeDecision(pr)).toMatchObject({
            kind: "merged",
            actor: "default",
          });
          expect(JSON.stringify(yield* store.listMessages(id))).toContain(
            "already merged acme/app#12",
          );
        }),
      );
    }).pipe(Effect.scoped),
);

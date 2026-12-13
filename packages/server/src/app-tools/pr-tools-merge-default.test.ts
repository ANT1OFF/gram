// A merge's last safe stop and a default merge's launch, through the real merge_when_ready and its
// launch: a stop recorded while a merge launches says it may still land, and a default launches
// only under its own standing authorization. Invented repository and threads; no GitHub or merge.
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { MergeRecheckMs } from "../git/merge-when-ready.ts";
import { hasGit } from "../git/test-repo.ts";
import { armDefaultDecision } from "../persistence/pr-merge-decisions.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { SqlClient } from "../platform/unstable.ts";
import {
  atAutonomy,
  completeTurn,
  makeWorld,
  openOrchestrator,
  publishGit,
  settle,
  spawn,
  waitReal,
  withServer,
} from "../orchestration/test-harness.ts";
import { AppToolRegistry } from "./registry.ts";
import { armedWorkerBadge } from "./pr-tools-kit.ts";

/** A worker at full autonomy on acme/app#12, bound and not yet ready. */
const boundWorker = (world: Parameters<typeof openOrchestrator>[0]) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const registry = yield* AppToolRegistry;
    const { session, thread } = yield* openOrchestrator(world);
    const worker = yield* spawn(session, { feature: "voice-desktop" });
    yield* completeTurn(worker.session);
    yield* atAutonomy(thread, "full", { mergeDefault: "whenReady" });
    yield* store.updateThread(worker.thread.id, (t) => ({
      ...t,
      checkout: { ...t.checkout, branchMade: true },
    }));
    world.prHeads.set(12, { headRefName: worker.thread.checkout.branch! });
    const tools = registry.forTransport(worker.thread.id, "worker");
    const tool = (name: string) => tools.find((t) => t.descriptor.name === name)!;
    yield* tool("pr_bind").run({ repo: "acme/app", number: 12 });
    const publish = (approved: boolean) =>
      store
        .getThread(worker.thread.id)
        .pipe(Effect.flatMap((t) => publishGit(world, t, { pr: armedWorkerBadge(approved) })));
    yield* publish(false);
    const merges = () => world.ghCalls.filter((c) => c[2] === "merge");
    const other = yield* spawn(session, { feature: "release-notes" });
    yield* completeTurn(other.session);
    const asOther = (name: string) =>
      registry.forTransport(other.thread.id, "worker").find((t) => t.descriptor.name === name)!;
    return { store, worker, other, tool, asOther, publish, merges };
  });

describe("a merge launched by merge_when_ready", () => {
  it.effect.skipIf(!hasGit)(
    "a stop recorded while its merge launches says the merge may still land",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { tool, asOther, publish, merges } = yield* boundWorker(world);
            yield* tool("merge_when_ready").run({});
            const release = yield* Deferred.make<void>();
            let launching = false;
            world.mergeLaunch = Effect.sync(() => (launching = true)).pipe(
              Effect.andThen(Deferred.await(release)),
            );
            yield* publish(true);
            yield* waitReal(
              "the launch",
              Effect.sync(() => launching || undefined),
            );
            // Another thread's stop of the pull request, which it doesn't bind.
            const stopped = yield* asOther("merge_when_ready").run({
              pr: "acme/app#12",
              enabled: false,
            });
            expect(stopped).toMatchObject({ mergeWhenReady: false });
            expect(JSON.stringify(stopped)).toContain("acme/app#12 had already been launched");
            world.mergeLaunch = undefined;
            yield* Deferred.succeed(release, undefined);
            yield* settle;
            expect(merges()).toHaveLength(1);
          }),
        );
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(!hasGit)("a stop after Gram saw its merge land says it had merged", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const id = yield* withServer(
        world,
        Effect.gen(function* () {
          const { store, worker, tool, publish, merges } = yield* boundWorker(world);
          yield* tool("merge_when_ready").run({});
          yield* publish(true);
          yield* waitReal(
            "the merge settled",
            store.listMergeFences.pipe(
              Effect.map(
                (fences) =>
                  (merges().length > 0 && fences.every((f) => f.pending === undefined)) ||
                  undefined,
              ),
            ),
          );
          const stopped = yield* tool("merge_when_ready").run({
            pr: "acme/app#12",
            enabled: false,
          });
          expect(JSON.stringify(stopped)).toContain("acme/app#12 had already merged");
          expect(JSON.stringify(stopped)).not.toContain("may still land");
          return worker.thread.id;
        }),
      );
      yield* withServer(
        world,
        Effect.gen(function* () {
          const tools = (yield* AppToolRegistry).forTransport(id, "worker");
          const stopped = yield* tools
            .find((t) => t.descriptor.name === "merge_when_ready")!
            .run({ pr: "acme/app#12", enabled: false });
          expect(stopped).toMatchObject({
            mergeWhenReady: false,
            alreadyMerged: expect.stringContaining("acme/app#12 had already merged"),
          });
        }),
      );
    }).pipe(Effect.scoped),
  );

  for (const otherBinder of [false, true])
    it.effect.skipIf(!hasGit)(
      `a launch whose intent was replaced just before its fence ends there, and never retries${otherBinder ? " even with another binder" : ""}`,
      () =>
        Effect.gen(function* () {
          const world = yield* makeWorld;
          yield* withServer(
            world,
            Effect.gen(function* () {
              const { store, worker, other, tool, publish, merges } = yield* boundWorker(world);
              const pr = { repo: "acme/app", number: 12 };
              if (otherBinder) {
                const armed = yield* store.armDefault(worker.thread.id, pr, () => true);
                expect(armed?.boundPr?.mergeWhenReady?.defaultAuthorization).toEqual(
                  expect.any(String),
                );
              } else yield* tool("merge_when_ready").run({});
              const setAt = (yield* store.getThread(worker.thread.id)).boundPr!.mergeWhenReady!
                .setAt;
              const original = store.reserveMergeFence;
              let replaced = false;
              const fenced: Array<unknown> = [];
              // A fresh manual arm takes the intent's place after the launch's last live checks, just
              // before its fence: the real authority callback then refuses it as well.
              store.reserveMergeFence = (...args: Parameters<typeof original>) =>
                Effect.gen(function* () {
                  if (!replaced) {
                    replaced = true;
                    if (otherBinder)
                      yield* store
                        .recordPrMergeDecision({ ...pr, kind: "stopped", actor: other.thread.id })
                        .pipe(Effect.orDie);
                    yield* store
                      .updateThread(worker.thread.id, (t) => ({
                        ...t,
                        boundPr: {
                          ...t.boundPr!,
                          mergeWhenReady: otherBinder
                            ? { method: "squash", allowedBy: "autonomy", setAt: setAt + 1 }
                            : { ...t.boundPr!.mergeWhenReady!, setAt: setAt + 1 },
                        },
                      }))
                      .pipe(Effect.orDie);
                    if (otherBinder) {
                      yield* store
                        .updateThread(other.thread.id, (t) => ({
                          ...t,
                          boundPr: { repo: "acme/app", number: 12, monitor: false },
                        }))
                        .pipe(Effect.orDie);
                      expect(
                        (yield* store.getThread(other.thread.id).pipe(Effect.orDie)).boundPr
                          ?.number,
                      ).toBe(12);
                    }
                  }
                  const reserved = yield* original(...args);
                  fenced.push(reserved);
                  return reserved;
                });
              yield* publish(true);
              yield* waitReal(
                "the replacement",
                Effect.sync(() => replaced || undefined),
              );
              // A retry would follow at once (no wait between rechecks here), before things settle.
              yield* settle;
              store.reserveMergeFence = original;
              // One fence, stale, and no retry: the launch is never taken as contention to try again.
              expect(fenced).toEqual(["stale"]);
              expect(world.freshPrReads.filter((read) => read === "acme/app#12")).toHaveLength(1);
              expect(merges()).toEqual([]);
              const bound = (yield* store.getThread(worker.thread.id)).boundPr;
              expect(bound?.mergeWhenReady?.setAt).toBe(setAt + 1);
              expect(bound?.mergeWhenReady?.defaultAuthorization).toBeUndefined();
              expect(bound?.mergeWaiting).toBeUndefined();
            }),
          );
        }).pipe(Effect.scoped, Effect.provideService(MergeRecheckMs, 0)),
    );

  for (const standing of [true, false])
    it.effect.skipIf(!hasGit)(
      `a default merge ${standing ? "launches under its own authorization" : "whose authorization no longer stands ends for good"}`,
      () =>
        Effect.gen(function* () {
          const world = yield* makeWorld;
          yield* withServer(
            world,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const { store, worker, tool, publish, merges } = yield* boundWorker(world);
              // Armed as stage 3 will: the conditional insert, then the intent through the store.
              yield* tool("merge_when_ready").run({});
              const manual = (yield* store.getThread(worker.thread.id)).boundPr!.mergeWhenReady!;
              yield* sql`DELETE FROM pr_merge_decisions`;
              const authorization = yield* armDefaultDecision(
                sql,
                { repo: "acme/app", number: 12 },
                worker.thread.id,
                1,
              );
              yield* store.updateThread(worker.thread.id, (t) => ({
                ...t,
                boundPr: {
                  ...t.boundPr!,
                  mergeWhenReady: { ...manual, defaultAuthorization: authorization! },
                },
              }));
              const fences: Array<unknown> = [];
              world.mergeLaunch = store.listMergeFences.pipe(
                Effect.map((all) => void fences.push(...all.map((f) => f.pending))),
              );
              if (!standing)
                yield* sql`UPDATE pr_merge_decisions SET kind = 'armed', grant_id = NULL`;
              yield* publish(true);
              if (standing) {
                yield* waitReal(
                  "the merge",
                  Effect.sync(() => merges().length > 0 || undefined),
                );
                expect(fences).toEqual([expect.objectContaining({ authorization })]);
                return;
              }
              yield* waitReal(
                "the default taken off",
                store
                  .getThread(worker.thread.id)
                  .pipe(Effect.map((t) => t.boundPr?.mergeWhenReady === undefined || undefined)),
              );
              yield* settle;
              expect(merges()).toEqual([]);
              expect(
                (yield* store.getThread(worker.thread.id)).boundPr?.mergeWaiting,
              ).toBeUndefined();
            }),
          );
        }).pipe(Effect.scoped),
    );
});

import { RequestId } from "@gram/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { makeWorld, openOrchestrator, withServer } from "../orchestration/test-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { SqlClient } from "../platform/unstable.ts";

it.effect("a second server boot in the same process retires the first boot's merge card", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const pr = { repo: "acme/app", number: 12 };
    const id = RequestId.make("cut");
    const owner = yield* withServer(
      world,
      Effect.gen(function* () {
        const { thread } = yield* openOrchestrator(world);
        return thread.id;
      }),
    );
    yield* Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.reserveMergeRequest(id, owner, { pr, decliner: "user" });
      yield* store.putRequest(
        owner,
        {
          id,
          kind: "approval",
          toolName: "mcp__gram__merge_when_ready",
          displayName: "Merge",
          input: {},
          suggestions: [],
        },
        1,
      );
      expect(yield* store.listRequests(owner)).toHaveLength(1);
    }).pipe(Effect.provide(ThreadStore.layerSqlite(`${world.dir}/gram.db`)));
    yield* withServer(
      world,
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const sql = yield* SqlClient.SqlClient;
        expect(yield* store.listRequests(owner)).toEqual([]);
        expect(yield* sql`SELECT request_id FROM pr_merge_requests`).toEqual([]);
        expect(yield* store.prMergeDecision(pr)).toMatchObject({
          kind: "uncertain",
          actor: "interrupted",
        });
        expect(yield* store.claimRestoration(pr)).toBeDefined();
      }),
    );
  }).pipe(Effect.scoped),
);

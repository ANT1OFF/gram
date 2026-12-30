import { afterAll, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { join } from "node:path";
import {
  makeWorld,
  worldFrom,
  withServer,
  type Server,
  type World,
} from "../orchestration/test-harness.ts";
import { SqlClient } from "../platform/unstable.ts";

/**
 * For races that only read the checkout. Exercise the entire setup once and checkpoint it before
 * shutting the server down. Each case boots its own server with a new database and GitHub state.
 * Only the paths the database points at (the real, unchanged worktrees) outlive the setup.
 */
export const mergeWorld = <A, E>(
  prepare: (world: World) => Effect.Effect<A, E, Server | Scope.Scope>,
) => {
  const scope = Scope.makeUnsafe();
  afterAll(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  const seed = Effect.runSync(
    Effect.cached(
      Effect.gen(function* () {
        const source = yield* makeWorld.pipe(Scope.provide(scope));
        const path = join(source.dir, "snapshot.db");
        const data = yield* withServer(
          source,
          Effect.gen(function* () {
            const result = yield* prepare(source);
            expect(source.ghCalls.filter((call) => call[2] === "merge")).toEqual([]);
            const sql = yield* SqlClient.SqlClient;
            yield* sql`VACUUM INTO ${path}`;
            return result;
          }),
        );
        const { repo, prHeads, states, createdPrAt } = source;
        return { repo, prHeads, states, createdPrAt, path, data };
      }),
    ),
  );
  return Effect.gen(function* () {
    const { repo, prHeads, states, createdPrAt, path, data } = yield* seed;
    const world: World = {
      ...(yield* worldFrom({ repo, path })),
      prHeads: structuredClone(prHeads),
      states: structuredClone(states),
      ...(createdPrAt === undefined ? {} : { createdPrAt }),
    };
    return { world, data: structuredClone(data) };
  });
};

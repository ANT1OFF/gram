import { LOCAL_HOST_ID } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { GitCheckoutLive } from "../git/checkout.ts";
import { run } from "../git/test-repo.ts";
import { CheckoutService } from "../runtime/hooks.ts";
import { makeWorld, withServer, type Server, type World } from "./test-harness.ts";

const localWorkerCheckouts = (world: World) =>
  Layer.effect(
    CheckoutService,
    Effect.map(CheckoutService, (live) =>
      CheckoutService.of({
        ...live,
        prepare: (request, open, root) => {
          if (
            root !== world.repo ||
            request.kind !== "newWorktree" ||
            request.base !== undefined ||
            request.untrusted === true ||
            (request.hostId !== undefined && request.hostId !== LOCAL_HOST_ID)
          ) {
            return live.prepare(request, open, root);
          }
          return Effect.sync(() => {
            const path = mkdtempSync(join(world.dir, "worker-"));
            run(root, "worktree", "add", "-b", request.branch, "--", path, "HEAD");
            return { kind: "worktree" as const, path, branch: request.branch, repoRoot: root };
          });
        },
      }),
    ),
  ).pipe(Layer.provide(GitCheckoutLive));

/**
 * A server for session and messaging tests. Workers get distinct local Git worktrees off
 * HEAD in one command. Base selection, untrusted checkouts, other repositories and machines
 * still use the live checkout service, as do presence checks and release.
 */
export const localWorkerWorld = Effect.map(makeWorld, (world) => {
  world.checkouts = localWorkerCheckouts(world);
  return world;
});

export const inLocalWorkerServer = <A, E>(
  body: (world: World) => Effect.Effect<A, E, Server | Scope.Scope>,
) =>
  Effect.gen(function* () {
    const world = yield* localWorkerWorld;
    return yield* withServer(world, body(world));
  });

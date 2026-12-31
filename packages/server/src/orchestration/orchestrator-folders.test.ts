// The repositories an orchestrator on a machine reaches, as its workspace gains and loses some
// while that machine is away.
import * as nodePath from "node:path";
import { expect, it } from "@effect/vitest";
import { GitError, HostId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { GitCheckoutLive } from "../git/checkout.ts";
import { CheckoutService } from "../runtime/hooks.ts";
import { makeRepo } from "../git/test-repo.ts";
import { ServerWork } from "../host/ownership.ts";
import { RemoteHosts, type RemoteHostsShape } from "../host/remote-hosts.ts";
import { makeStopMarks } from "../host/stop-marks.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { Orchestration } from "./service.ts";
import {
  GIT_HEAVY,
  makeWorld,
  openOrchestratorAcross,
  serverLayer,
  settle,
  waitReal,
} from "./test-harness.ts";

const BOX = HostId.make("m-0123456789abcdef01234567");

it.effect(
  "keeps its folders through a rename while the machine is away, and gains a repository once it is back",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const machine: { since?: number } = {};
        const listeners = new Set<() => void>();
        world.checkouts = Layer.effect(
          CheckoutService,
          Effect.map(CheckoutService, (git) => ({
            ...git,
            prepare: (...input: Parameters<typeof git.prepare>) =>
              !("hostId" in input[0]) || input[0].hostId !== BOX
                ? git.prepare(...input)
                : machine.since === undefined
                  ? Effect.fail(new GitError({ message: "That machine is offline." }))
                  : Effect.succeed({
                      kind: "main" as const,
                      path: `/box/${nodePath.basename(nodePath.dirname(input[2]))}`,
                      hostId: BOX,
                    }),
          })),
        ).pipe(Layer.provide(GitCheckoutLive));
        const remote = Layer.succeed(RemoteHosts, {
          machines: { list: () => [], known: () => [], get: () => undefined },
          stops: makeStopMarks(),
          watch: (listener: () => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
          list: () => [
            {
              id: BOX,
              name: "box",
              confirmed: true,
              tools: [],
              ...(machine.since === undefined ? {} : { onlineSince: machine.since }),
            },
          ],
        } as unknown as RemoteHostsShape);
        const context = yield* Layer.build(serverLayer(world).pipe(Layer.provide(remote)));
        yield* Effect.gen(function* () {
          const store = yield* ThreadStore;
          const orchestration = yield* Orchestration;
          const { project, other, thread, workspaceId } = yield* openOrchestratorAcross(world);
          yield* store.updateThread(thread.id, (row) => ({
            ...row,
            checkout: { ...row.checkout, hostId: BOX },
            additionalDirectories: ["/box/other"],
          }));
          const folders = Effect.map(
            store.getThread(thread.id),
            (row) => row.additionalDirectories ?? [],
          );
          const save = (
            name: string,
            projectIds: readonly [typeof project.id, ...Array<typeof project.id>],
          ) =>
            orchestration.saveWorkspace({
              id: workspaceId,
              name,
              projectIds,
              homeProjectId: project.id,
            });

          yield* save("renamed", [project.id, other.id]);
          yield* settle;
          expect(yield* folders).toEqual(["/box/other"]);

          yield* save("renamed", [other.id, project.id]);
          yield* settle;
          expect(yield* folders).toEqual(["/box/other"]);

          const root = makeRepo(nodePath.join(world.dir, "third"));
          const third = yield* store.ensureProject({ root, name: "third" });
          yield* save("renamed", [project.id, other.id, third.id]);
          yield* settle;
          machine.since = 1;
          for (const listener of listeners) listener();
          yield* waitReal(
            "both folders",
            Effect.map(folders, (all) => (all.length === 2 ? all : undefined)),
          );
          expect((yield* folders).toSorted()).toEqual(["/box/other", "/box/third"]);

          const behind = Effect.map(store.getWorkspace(workspaceId), (row) => row.foldersBehind);
          yield* waitReal(
            "nothing left to follow",
            Effect.map(behind, (ids) => (ids === undefined ? true : undefined)),
          );

          delete machine.since;
          for (const listener of listeners) listener();
          yield* save("renamed", [project.id, third.id]);
          yield* waitReal(
            "the removed repository gone",
            Effect.map(folders, (all) => (all.includes("/box/other") ? undefined : true)),
          );
          expect(yield* behind).toBeDefined();
          machine.since = 2;
          for (const listener of listeners) listener();
          yield* waitReal(
            "the kept repository back",
            Effect.map(behind, (ids) => (ids === undefined ? true : undefined)),
          );
          expect(yield* folders).toEqual(["/box/third"]);

          const stale = yield* Effect.flip(
            orchestration.saveWorkspace({
              id: workspaceId,
              name: "late",
              projectIds: [project.id],
              homeProjectId: project.id,
              expected: { name: "renamed", projectIds: [project.id, other.id] },
            }),
          );
          expect(stale.message).toContain("changed meanwhile");
        }).pipe(Effect.provide(context), Effect.provideService(ServerWork, true));
      }),
    ),
  GIT_HEAVY,
);

import type { OrchestratorCharter, PrStatus, Thread } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ready } from "../app-tools/pr-tools-kit.ts";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import {
  atAutonomy,
  completeTurn,
  openOrchestrator,
  publishGit,
  spawn,
  waitReal,
  type World,
} from "../orchestration/test-harness.ts";
import { MergeDefaultLive } from "./merge-default.ts";

export const intentOn = (of: Thread, number: number) =>
  [of.boundPr, ...(of.extraPrs ?? [])].find((pr) => pr?.number === number)?.mergeWhenReady;

export const prOf = (number: number, overrides: Partial<PrStatus> = {}) =>
  ready({ number, url: `https://github.com/acme/app/pull/${number}`, ...overrides });

/**
 * A worker at full autonomy in a workspace whose charter has `charter` on top, following acme/app#12
 * as its main PR and #13 beside it, with the merge default running.
 */
export const workerWithTwoPrs = (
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
    const own = (pr: PrStatus): PrStatus => ({ headRef: branch, ...pr });
    const publish = (main: PrStatus, extras: ReadonlyArray<PrStatus>) =>
      Effect.gen(function* () {
        yield* publishGit(world, yield* current(), {
          pr: own(main),
          extraPrs: extras.map(own),
        });
      });
    const armed = (number: number) =>
      waitReal(
        `acme/app#${number} armed by the merge default`,
        current().pipe(Effect.map((now) => intentOn(now, number))),
      );
    return { thread, worker, tool, current, intentOn, publish, armed, store, branch, registry };
  });

export const merges = (world: World) => world.ghCalls.filter((call) => call[2] === "merge");

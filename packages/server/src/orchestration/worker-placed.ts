import {
  AppToolError,
  effectiveCheckout,
  hostOf,
  type Thread,
  type ThreadId,
} from "@gram/contracts";
import type { WorkerPackingAllowance } from "@gram/contracts/worker-packing-allowance";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { OnDemand } from "../embedding/on-demand.ts";
import type { MachineClaims } from "../embedding/worker-machine-claims.ts";
import { embeddedSource, type WorkerMachineSource } from "../embedding/worker-machines.ts";
import { ownerSubject } from "../host/ownership.ts";
import type { SignedInWorkers } from "../embedding/signed-in-workers.ts";
import type { RemoteHosts } from "../host/remote-hosts.ts";
import type { WorkerHosts } from "../host/worker-host.ts";
import type { ThreadStore } from "../persistence/thread-store.ts";
import type { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { isLiveWorker } from "./ledger.ts";
import type { Orchestration } from "./service.ts";

const unread = (tool: string) => () =>
  new AppToolError({ tool, message: "The workspace's workers can't be read now." });

/** What the sandbox planner reads: the tools' own services, as `tools.ts` has them. */
export interface WorkerSandboxDeps {
  readonly orchestration: Orchestration["Service"];
  readonly store: ThreadStore["Service"];
  readonly onDemand: OnDemand["Service"] | undefined;
  readonly signedIn: SignedInWorkers["Service"] | undefined;
  readonly workerHosts: WorkerHosts["Service"] | undefined;
  readonly joined: () => ReturnType<RemoteHosts["Service"]["list"]>;
  /** Whose each worker machine is (`worker-machine-claims.ts`). Left out: kept in memory. */
  readonly claims?: MachineClaims | undefined;
  /** The sessions, asked which archived threads are still busy (`busy`, where that isn't given). */
  readonly runtimes?: Pick<ThreadRuntimes["Service"], "summaryOf"> | undefined;
  /**
   * Of these archived threads, those still busy in their session: they keep their place. It is
   * asked as a session opens, with that thread's own lock held, and while placements wait their
   * turn, so it reads only what takes no thread's lock: a turn, a start, a queued message or a
   * request waiting.
   */
  readonly busy?:
    | ((archived: ReadonlyArray<Thread>) => Effect.Effect<ReadonlySet<ThreadId>>)
    | undefined;
}

type Store = WorkerSandboxDeps["store"];

const workspaceOf = (store: Store, caller: ThreadId, tool: string) =>
  store.getThread(caller).pipe(
    Effect.mapError(unread(tool)),
    Effect.map((thread) => thread.workspaceId),
  );

/** The charter of the workspace `caller` orchestrates, or works in. Undefined: it has none. */
export const charterOf = (store: Store, caller: ThreadId, tool: string) =>
  Effect.gen(function* () {
    const workspaceId = yield* workspaceOf(store, caller, tool);
    if (workspaceId === undefined) return undefined;
    return Option.getOrUndefined(yield* store.getWorkspace(workspaceId).pipe(Effect.option))
      ?.charter;
  });

/**
 * Every open thread, and which workers of `caller`'s workspace the ledger reads as finished: what
 * decides who counts against a machine's cap.
 */
export const placedThreads = (
  { store, orchestration }: Pick<WorkerSandboxDeps, "store" | "orchestration">,
  caller: ThreadId,
  tool: string,
) =>
  Effect.gen(function* () {
    const threads = yield* store.listThreads.pipe(Effect.mapError(unread(tool)));
    const workspaceId = yield* workspaceOf(store, caller, tool);
    const ledger =
      workspaceId === undefined
        ? undefined
        : Option.getOrUndefined(yield* orchestration.ledger(workspaceId).pipe(Effect.option));
    return {
      threads,
      finished: new Set(
        (ledger?.features ?? [])
          .flatMap((feature) => feature.workers)
          .filter((worker) => !isLiveWorker(worker))
          .map((worker) => worker.threadId),
      ),
    };
  });

/**
 * Where the orchestrator `orchestratorId`'s workers' machines come from: the embedder's provider for
 * the person whose host it is on, or the hosted server the app is signed in to. Undefined: neither.
 */
export const workerMachineSourceFor = (
  {
    store,
    onDemand,
    signedIn,
    workerHosts,
    joined,
  }: Omit<WorkerSandboxDeps, "orchestration" | "claims" | "busy" | "runtimes">,
  orchestratorId: ThreadId,
  tool: string,
) =>
  Effect.gen(function* () {
    const orchestrator = yield* store
      .getThread(orchestratorId)
      .pipe(
        Effect.mapError(
          () => new AppToolError({ tool, message: "The orchestrator's thread can't be read now." }),
        ),
      );
    const ownHost = hostOf(effectiveCheckout(orchestrator));
    const holder = workerHosts?.ownerOf(ownHost);
    const owner = ownerSubject(holder);
    const found: WorkerMachineSource | { readonly refused: string } | undefined =
      onDemand !== undefined
        ? owner === undefined
          ? undefined
          : embeddedSource(onDemand, owner, joined)
        : signedIn !== undefined && holder === undefined
          ? yield* signedIn.source.pipe(
              Effect.map((each) => ("refused" in each ? each : each.source)),
            )
          : undefined;
    return found;
  });

/**
 * What the provider of `orchestratorId`'s workers' machines allows for packing them
 * (`choices.sharing.packing`). Undefined: it says nothing, none is offered, or it can't be read.
 */
export const packingAllowanceOf = (
  deps: Parameters<typeof workerMachineSourceFor>[0],
  orchestratorId: ThreadId,
): Effect.Effect<WorkerPackingAllowance | undefined> =>
  workerMachineSourceFor(deps, orchestratorId, "settings").pipe(
    Effect.flatMap((found) =>
      found === undefined || "refused" in found
        ? Effect.succeed(undefined)
        : Effect.map(found.sharing, (offer) => offer?.packing),
    ),
    Effect.orElseSucceed(() => undefined),
  );

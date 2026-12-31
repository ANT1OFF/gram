import { dreamSupportFor } from "@gram/agents";
import {
  effectiveCheckout,
  type HostId,
  hostOf,
  type InvalidState,
  LOCAL_HOST_ID,
  type ModelRef,
  type WorkspaceState,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ReadingAs, SERVER } from "../embedding/readable-by.ts";
import { agentCaller, RoutedFor } from "../host/ownership.ts";
import type { RemoteHosts } from "../host/remote-hosts.ts";
import type { WorkerHosts } from "../host/worker-host.ts";
import type { ThreadStore } from "../persistence/thread-store.ts";
import type { AgentHosts } from "../runtime/agent-hosts.ts";
import { refuseOrDefer } from "./automatic-dream.ts";

/**
 * Where a memory update runs on a server whose sessions run on machines (`hosts.elsewhere`): the
 * workspace's orchestrator's machine, for its owner.
 *
 * - `dreamMachine`: that machine, or undefined where sessions run here.
 * - `machineCannot`: why it can't run one now, as the machine told while online. One that is off
 *   holds only a scheduled update; one a person asked for waits for it, as their threads do.
 * - `asWorkspaceOwner`: runs an effect for that machine's owner.
 */
export const makeDreamMachine = (deps: {
  readonly store: ThreadStore["Service"];
  readonly hosts: AgentHosts["Service"];
  readonly workerHosts: WorkerHosts["Service"] | undefined;
  readonly remoteHosts: RemoteHosts["Service"] | undefined;
}) => {
  const { store, hosts, workerHosts, remoteHosts } = deps;
  const dreamMachine = (
    workspace: WorkspaceState["workspace"],
    model: ModelRef,
    automatic: boolean,
  ): Effect.Effect<HostId | undefined, InvalidState> =>
    Effect.gen(function* () {
      if (hosts.elsewhere !== true) return undefined;
      if (dreamSupportFor(model.agent, { kind: "implementation" }).mode !== "confined")
        return yield* refuseOrDefer(
          automatic,
          "This Gram runs no work itself, and a memory update runs on a machine in Claude Code only. Pick a Claude Code model for it.",
        );
      const orchestrator =
        workspace.orchestratorThreadId === undefined
          ? undefined
          : yield* store
              .getThread(workspace.orchestratorThreadId)
              .pipe(Effect.orElseSucceed(() => undefined));
      const machine =
        orchestrator === undefined ? undefined : hostOf(effectiveCheckout(orchestrator));
      if (machine === undefined || machine === LOCAL_HOST_ID)
        return yield* refuseOrDefer(
          automatic,
          `This Gram runs no work itself, and ${workspace.name}'s orchestrator has no machine for a memory update to run on yet. Start the orchestrator, then try again.`,
        );
      return machine;
    });

  const machineCannot = (
    hostId: HostId | undefined,
    scheduled: boolean,
  ): Effect.Effect<string | undefined> =>
    Effect.gen(function* () {
      if (hostId === undefined || remoteHosts === undefined) return undefined;
      const machine = remoteHosts.list().find((each) => each.id === hostId);
      const name = machine?.name ?? "the machine";
      const there =
        !remoteHosts.stops.holding(hostId) &&
        Option.isSome(yield* remoteHosts.connection(hostId).pipe(Effect.option));
      if (!there)
        return scheduled
          ? `${name}, where the orchestrator runs, was off at the last check, and a scheduled update doesn't start it. It is checked again every 10 minutes.`
          : undefined;
      const where = `on ${name}, the orchestrator's machine, where a memory update runs`;
      if (machine?.claudeSignIn === "notSignedIn")
        return `Claude Code isn't signed in ${where}. Sign in there, then update again.`;
      if (machine?.tools?.some((tool) => tool.tool === "claude" && !tool.found) === true)
        return `Claude Code isn't installed ${where}. Install it there, then update again.`;
      return undefined;
    });

  const asWorkspaceOwner =
    (workspace: WorkspaceState) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
      hosts.elsewhere !== true || workerHosts === undefined
        ? effect
        : Effect.gen(function* () {
            const id = workspace.workspace.orchestratorThreadId;
            const orchestrator =
              id === undefined
                ? undefined
                : yield* store.getThread(id).pipe(Effect.orElseSucceed(() => undefined));
            if (orchestrator === undefined) return yield* effect;
            return yield* effect.pipe(
              Effect.provideService(
                RoutedFor,
                agentCaller(
                  workerHosts.ownerOf(hostOf(effectiveCheckout(orchestrator))),
                  orchestrator,
                ),
              ),
              Effect.provideService(ReadingAs, SERVER),
            );
          });

  return { dreamMachine, machineCannot, asWorkspaceOwner };
};

import {
  autonomyOf,
  mergesWhenReadyByDefault,
  orchestratorConnectors,
  orchestratorPeerMessaging,
  effectiveCheckout,
  hostOf,
  isLocalHost,
  sendsReplies,
  VERIFY_FILE,
  type PermissionMode,
  type Thread,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { portLinkNote } from "../../ports/link-note.ts";
import type { SessionPolicy } from "../../runtime/thread-runtimes.ts";
import { dreamRolePromptFor } from "../dream-prompt.ts";
import { plainPrompt, rolePrompt, type SessionPlace, workerPrompt } from "../prompt.ts";
import {
  admittedForRole,
  browserGrant,
  modeAfterDowngrade,
  outwardGateFor,
  mcpListsFor,
  toolAudience,
} from "../rules.ts";
import { worktreesOf, type OrchestrationKit } from "./kit.ts";

const hasVerifyRecipe = (thread: Thread): boolean => {
  const checkout = effectiveCheckout(thread);
  return isLocalHost(checkout) && existsSync(join(checkout.repoRoot ?? checkout.path, VERIFY_FILE));
};
/** The session policy each thread opens with. */
export const makeSessionPolicy = (kit: OrchestrationKit) => {
  const { store, findWorkspace, findThread, openedInAuto, workerMachinesOffered, joinedMachines } =
    kit;

  const placeOf = (thread: Thread): SessionPlace | undefined => {
    const checkout = effectiveCheckout(thread);
    if (isLocalHost(checkout)) return { kind: "local" };
    const machine = joinedMachines().find((each) => each.id === hostOf(checkout));
    if (machine === undefined) return undefined;
    return machine.kind === "provisioned"
      ? { kind: "provisioned" }
      : { kind: "joined", name: machine.name };
  };

  const rolePolicyFor = (thread: Thread): Effect.Effect<SessionPolicy> =>
    Effect.gen(function* () {
      const settings = yield* store.getSettings;
      const confined = thread.role === "dream" ? { confineWrites: true } : {};
      if (thread.role === undefined && thread.spawnedBy === undefined) {
        const place = placeOf(thread);
        const instructions = plainPrompt({
          agent: thread.model.agent,
          ...(place === undefined ? {} : { place }),
          profiled: thread.profile !== undefined,
        });
        return {
          audience: "plain",
          outwardGate: undefined,
          ...confined,
          ...(thread.workspaceId === undefined ? {} : { noSharedServers: true }),
          ...browserGrant(thread, "plain", settings),
          ...(instructions === undefined ? {} : { instructions }),
        };
      }
      const state = yield* findWorkspace(thread.workspaceId);
      const audience = toolAudience({ thread, workspace: state?.workspace });
      const outwardGate = outwardGateFor({
        thread,
        workspace: state?.workspace,
        charter: state?.charter,
      });
      if (audience === "orchestrator" && state !== undefined) {
        const projects = new Map((yield* store.listProjects).map((p) => [p.id, p]));
        const workerMachines = yield* workerMachinesOffered;
        return {
          audience,
          outwardGate,
          pinCwd: true,
          noBlockingAsk: true,
          ...(orchestratorPeerMessaging(settings) ? { peerMessaging: true } : {}),
          ...browserGrant(thread, audience, settings, state.charter),
          ...mcpListsFor({
            audience,
            orchestrated:
              thread.model.agent === "claude" ? orchestratorConnectors(settings) : undefined,
            charter: state.charter,
          }),
          instructions: rolePrompt({
            workspaceName: state.workspace.name,
            autonomy: autonomyOf(state.charter),
            agent: thread.model.agent,
            gated: outwardGate !== undefined,
            sendsReplies: sendsReplies(thread),
            ...(workerMachines === undefined ? {} : { workerMachines }),
            place: placeOf(thread),
            ...(kit.config.mergeUnavailable === undefined ? {} : { mergeUnavailable: true }),
            projects: state.workspace.projectIds.flatMap((id) => {
              const project = projects.get(id);
              return project === undefined
                ? []
                : [
                    {
                      name: project.name,
                      root: project.root,
                      home: id === state.workspace.homeProjectId,
                      folder:
                        state.workspace.fromProfile === true &&
                        id === state.workspace.homeProjectId,
                    },
                  ];
            }),
          }),
        };
      }
      if (audience === "worker" && thread.spawnedBy !== undefined) {
        const orchestrator = yield* findThread(thread.spawnedBy.threadId);
        const extras = thread.extraCheckouts ?? [];
        const machine = joinedMachines().find(
          (each) => each.id === hostOf(effectiveCheckout(thread)),
        );
        return {
          audience,
          outwardGate,
          noBlockingAsk: true,
          ...browserGrant(thread, audience, settings, state?.charter),
          ...mcpListsFor({ audience, orchestrated: undefined, charter: state?.charter }),
          instructions: workerPrompt({
            feature: thread.spawnedBy.feature,
            orchestratorTitle: orchestrator?.title ?? "an orchestrator that has since closed",
            autonomy:
              outwardGate === "all"
                ? "supervised"
                : outwardGate === "irreversible"
                  ? "publish"
                  : "full",
            agent: thread.model.agent,
            gated: outwardGate !== undefined,
            ...(hasVerifyRecipe(thread) ? { verifyRecipe: true } : {}),
            place: placeOf(thread),
            ...(kit.config.mergeUnavailable === undefined ? {} : { mergeUnavailable: true }),
            ...(state !== undefined && mergesWhenReadyByDefault(state.charter)
              ? { mergesWhenReady: true }
              : {}),
            ...(machine?.onDemand !== undefined && machine.onDemand !== "worker"
              ? { orchestratorsMachine: true }
              : {}),
            ...(machine?.onDemand === "worker"
              ? {
                  ownMachine: true,
                  ...(thread.spawnedBy.placement?.packing === "shared" ||
                  thread.spawnedBy.placement?.packing === "named"
                    ? { sharedMachine: true }
                    : {}),
                }
              : {}),
            ...(extras.length === 0
              ? {}
              : { alsoIn: worktreesOf(yield* store.listProjects, extras) }),
          }),
        };
      }
      if (thread.role === "dream" && admittedForRole(thread.model.agent, "dream")) {
        return {
          audience: "plain",
          outwardGate,
          instructions: dreamRolePromptFor(thread.model.agent),
          ...confined,
        };
      }
      return { audience: "plain", outwardGate, ...confined };
    });

  const policyFor = (thread: Thread): Effect.Effect<SessionPolicy> =>
    Effect.map(rolePolicyFor(thread), (policy) => {
      const note =
        thread.role === "dream" ? undefined : portLinkNote(kit.config.threadPortUrl, thread);
      return note === undefined
        ? policy
        : { ...policy, instructions: [policy.instructions, note].filter(Boolean).join("\n\n") };
    });

  const opening = (thread: Thread): Effect.Effect<void> =>
    Effect.sync(() => {
      if (thread.mode !== "auto") return;
      if (
        thread.role === "orchestrator" ||
        (thread.role === undefined && thread.spawnedBy !== undefined)
      )
        openedInAuto.add(thread.id);
    });

  const modeAfterSwitch = (thread: Thread): Effect.Effect<PermissionMode | undefined> =>
    Effect.sync(() => {
      if (!openedInAuto.has(thread.id) || thread.mode === "auto") return undefined;
      openedInAuto.delete(thread.id);
      return modeAfterDowngrade({ openedIn: "auto", reported: thread.mode });
    });

  return { policyFor, opening, modeAfterSwitch };
};

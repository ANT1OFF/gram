import { InvalidState, type ModelRef, type Thread } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { hookedRoleRefusal } from "../gate-needs.ts";
import {
  admittedForRole,
  gateNeedsReason,
  narrowsConnectors,
  openCodeUnderConnectorSet,
  outwardGateFor,
} from "../rules.ts";
import type { OrchestrationKit } from "./kit.ts";

/**
 * Whether a thread may hold its role (orchestrator, worker, memory update) on `model`: its kind must
 * be admitted for the role, the decision hook must not refuse it (`hookedRoleRefusal`), and under
 * its workspace's gate it must have what `needsUnderGate` asks. A worker also can't move to OpenCode
 * under a connector set that narrows (`openCodeUnderConnectorSet`). Asked by a model change, an
 * adoption's reopen and a closed thread's reopen, before any session opens.
 */
export const makeRoleAdmission = (
  kit: Pick<OrchestrationKit, "findWorkspace" | "needsUnderGate" | "hookOn">,
) => {
  const { findWorkspace, needsUnderGate, hookOn } = kit;

  const checkAdmitted = (thread: Thread, model: ModelRef, asHolder = false) =>
    Effect.gen(function* () {
      const threadId = thread.id;
      if (thread.role !== undefined && !admittedForRole(model.agent, thread.role)) {
        return yield* new InvalidState({
          message:
            thread.role === "orchestrator"
              ? `This thread is a workspace's orchestrator, and ${model.agent} isn't admitted to orchestrate. Close it and open another to change that.`
              : `This thread is a memory update, and ${model.agent} isn't admitted for one.`,
          threadId,
        });
      }
      if (thread.spawnedBy !== undefined && !admittedForRole(model.agent, "worker")) {
        return yield* new InvalidState({
          message: `This thread is an orchestrator's worker, and ${model.agent} isn't admitted as one. Detach it from its orchestrator first.`,
          threadId,
        });
      }
      if (thread.role === "dream" || (thread.role === undefined && thread.spawnedBy === undefined))
        return;
      const state = yield* findWorkspace(thread.workspaceId);
      const profileGated =
        thread.profile !== undefined ||
        (thread.spawnedBy === undefined && state?.workspace.fromProfile === true);
      const hooked = profileGated
        ? undefined
        : yield* hookedRoleRefusal({ ...thread, model }, hookOn);
      if (hooked !== undefined) return yield* new InvalidState({ message: hooked, threadId });
      const unheld =
        thread.spawnedBy === undefined
          ? undefined
          : openCodeUnderConnectorSet(
              model.agent,
              state !== undefined && narrowsConnectors(state.charter),
            );
      if (unheld !== undefined) return yield* new InvalidState({ message: `${unheld}.`, threadId });
      const gate = outwardGateFor({
        thread: { ...thread, model },
        workspace:
          asHolder && state !== undefined
            ? { ...state.workspace, orchestratorThreadId: thread.id }
            : state?.workspace,
        charter: state?.charter,
      });
      const needs = yield* needsUnderGate(model, gate, thread.mode, thread);
      if (needs !== undefined) {
        const who = thread.role === "orchestrator" ? "a workspace's orchestrator" : "a worker";
        return yield* new InvalidState({
          message: `This thread is ${who} that asks before ${gate === "irreversible" ? "a merge" : "a push"}. ${gateNeedsReason(needs, model.agent, thread.mode)}${
            needs === "home"
              ? " Prepare the native approval home and start a fresh session, or choose a prepared gateway home."
              : needs === "mode"
                ? " Change its mode first."
                : ""
          }`,
          threadId,
        });
      }
    });

  const admits = (thread: Thread, asHolder = false) =>
    checkAdmitted(thread, thread.model, asHolder).pipe(
      Effect.match({ onFailure: () => false, onSuccess: () => true }),
    );

  return { checkAdmitted, admits };
};

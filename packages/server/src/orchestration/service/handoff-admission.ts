import {
  autonomyOf,
  InvalidState,
  type ModelRef,
  type Thread,
  type WorkspaceState,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import { checkFreshTarget, checkSwitchTarget } from "../../runtime/agent-switch.ts";
import { orchestratorGateRefusal } from "../gate-needs.ts";
import { admittedForRole, gateNeedsReason, gateOfAutonomy, kindName } from "../rules.ts";
import type { OrchestrationKit } from "./kit.ts";

export const makeHandoffAdmission = (kit: OrchestrationKit) => {
  const { store, hosts, needsUnderGate } = kit;
  const gateRefusal = (state: WorkspaceState, model: ModelRef) =>
    orchestratorGateRefusal(
      model,
      gateOfAutonomy(autonomyOf(state.charter)),
      state.workspace.fromProfile === true ? Effect.succeed(false) : kit.hookOn,
    );
  const validateSwitch = (state: WorkspaceState, thread: Thread, target: ModelRef) =>
    Effect.gen(function* () {
      if (
        thread.forkedFrom !== undefined ||
        thread.role !== "orchestrator" ||
        thread.workspaceId !== state.workspace.id ||
        state.workspace.orchestratorThreadId !== thread.id
      )
        return yield* new InvalidState({
          message:
            "This thread cannot transfer the workspace's orchestrator session. Review the current holder; forked or detached threads cannot be switched here.",
        });
      if (!admittedForRole(target.agent, "orchestrator"))
        return yield* new InvalidState({
          message: "Choose Claude Code, Codex, OpenCode or Antigravity for the orchestrator.",
        });
      yield* checkSwitchTarget(store, hosts, thread, target);
      const mode = thread.mode;
      const needs = yield* needsUnderGate(target, gateOfAutonomy(autonomyOf(state.charter)), mode);
      if (needs !== undefined)
        return yield* new InvalidState({
          message: `The selected ${kindName(target.agent)} session cannot preserve this workspace's approval policy in ${mode} mode. ${gateNeedsReason(needs, target.agent, mode)} No switch was started.`,
        });
      return mode;
    });

  const validateFreshOn = (state: WorkspaceState, thread: Thread, model: ModelRef) =>
    Effect.gen(function* () {
      if (
        thread.forkedFrom !== undefined ||
        thread.role !== "orchestrator" ||
        state.workspace.orchestratorThreadId !== thread.id
      )
        return yield* new InvalidState({
          message: "Only the workspace's orchestrator starts fresh on another model here.",
        });
      if (!admittedForRole(model.agent, "orchestrator"))
        return yield* new InvalidState({
          message: "Choose Claude Code, Codex, OpenCode or Antigravity for the orchestrator.",
        });
      const gate = gateOfAutonomy(autonomyOf(state.charter));
      const why = yield* orchestratorGateRefusal(
        model,
        gate,
        state.workspace.fromProfile === true ? Effect.succeed(false) : kit.hookOn,
      );
      if (why !== undefined) return yield* new InvalidState({ message: why });
      yield* checkFreshTarget(store, hosts, model, thread);
      const mode = thread.mode;
      if (mode === "plan" && model.agent !== thread.model.agent)
        return yield* new InvalidState({
          message: "Finish the plan in the current session before starting fresh on another agent.",
        });
      const needs = yield* needsUnderGate(model, gate, mode);
      if (needs !== undefined)
        return yield* new InvalidState({
          message: `A ${kindName(model.agent)} session can't keep this workspace's approval policy in ${mode} mode. ${gateNeedsReason(needs, model.agent, mode)} Nothing was started.`,
        });
    });

  return { validateSwitch, validateFreshOn, gateRefusal };
};

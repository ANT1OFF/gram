import type { OutwardGate } from "@gram/agents";
import type { ModelRef, PermissionMode } from "@gram/contracts";

/** What a gated thread would need to open a session that can enforce the gate. */
export type GateNeed = "home" | "harness" | "mode";

/** What `gateNeeds` weighs: a model, and the gate its thread's sessions would open under. */
export interface GateNeedsInput {
  readonly model: Pick<ModelRef, "agent" | "model">;
  /** The gate the thread's sessions open with (`outwardGateFor`); `undefined` is none. */
  readonly gate: OutwardGate | undefined;
  /** `model.profileId` names a gateway profile that exists. */
  readonly hasGatewayProfile: boolean;
  readonly mode: PermissionMode;
  /** The adapter's word on whether its gate holds in `mode` (`gateHoldsInMode`). */
  readonly gateHoldsInMode: boolean;
  readonly gateReady?: boolean | undefined;
  /** Existing provider history stays in its recorded home; user-home sessions cannot be gated. */
  readonly codexHome?: "user" | "owned" | "gateway" | undefined;
}

/**
 * What a gated thread lacks, shared by worker spawn, model changes and lowering autonomy.
 * The native Codex gate needs a prepared home. Antigravity and Grok Build have harness-wide gaps
 * in outward approval coverage, so changing the thread's mode cannot qualify either one.
 */
export const gateNeeds = (input: GateNeedsInput): GateNeed | undefined => {
  if (input.gate === undefined) return undefined;
  const { agent } = input.model;
  if (
    agent === "codex" &&
    (input.codexHome === "user" || (!input.hasGatewayProfile && input.gateReady !== true))
  ) {
    return "home";
  }
  if (input.gateHoldsInMode) return undefined;
  return agent === "antigravity" || agent === "grok" ? "harness" : "mode";
};

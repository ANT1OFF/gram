import type { OutwardGate } from "@gram/agents";
import {
  AUTONOMY_LABEL,
  FULL_ONLY_ORCHESTRATORS,
  type AgentKind,
  type Autonomy,
  type ModelRef,
  type PermissionMode,
  type Thread,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import { AGENT_NAMES } from "../runtime/agent-names.ts";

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

const HOLDS_NO_GATE: ReadonlyArray<AgentKind> = [...FULL_ONLY_ORCHESTRATORS, "opencode"];

/**
 * Whether `agent`'s sessions can't hold an outward gate in any mode: its outward approval has
 * harness-wide gaps. In Antigravity's and Grok Build's Auto and Bypass some external connector
 * calls run without reaching Gram; under a gate OpenCode's session turns only its shell into an
 * ask (`sessionRules`), so in Bypass every other tool, a connector's included, runs unasked.
 */
export const holdsNoGate = (agent: AgentKind): boolean => HOLDS_NO_GATE.includes(agent);

/**
 * What a gated thread lacks, shared by worker spawn, model changes and lowering autonomy.
 * The native Codex gate needs a prepared home. Antigravity, Grok Build and OpenCode have harness-wide gaps
 * in outward approval coverage (`holdsNoGate`), so changing the thread's mode cannot qualify either.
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
  return holdsNoGate(agent) ? "harness" : "mode";
};

const noGateWhy = (agent: AgentKind) =>
  `${AGENT_NAMES[agent]} cannot enforce Gram's outward approval gate for actions through external connectors.`;

/**
 * Why a worker on a harness that holds no gate (`holdsNoGate`) can't be started on, or moved to,
 * here: the workspace isn't with pushes and merges set to Allow (`autonomy`), or the decision hook is on (`hooked`),
 * which gates every session whatever the autonomy.
 */
export const needsFullReason = (agent: AgentKind, autonomy: Autonomy, hooked: boolean): string =>
  hooked
    ? `${AGENT_NAMES[agent]} can't run as a worker on this server: its host's policy asks before actions leave the machine, whatever the workspace's autonomy. ${noGateWhy(agent)} Choose Claude Code or Codex.`
    : `${AGENT_NAMES[agent]} workers need pushes and merges set to Allow, and this workspace's is ${AUTONOMY_LABEL[autonomy]}. ${noGateWhy(agent)} Set the workspace's pushes and merges to Allow, or choose Claude Code or Codex.`;

/** `needsFullReason` as a worker models list says it: one line, ending in its fix. */
export const needsFullLine = (agent: AgentKind, hooked: boolean): string =>
  hooked
    ? `this server's host policy asks before actions leave the machine, which ${AGENT_NAMES[agent]} cannot enforce; choose Codex or Claude Code in Settings → Workspaces`
    : `needs pushes and merges set to Allow: ${AGENT_NAMES[agent]} cannot enforce Gram's outward approval gate for external connectors; set this workspace's pushes and merges to Allow in Settings → Workspaces`;

/**
 * Why a session for `thread` may not open under `gate`, the gate it would actually open with: its
 * policy's (`outwardGateFor`, a profile's), or the decision hook's (`hooked`), which gates every
 * session whatever the workspace's autonomy. An orchestrator or a worker on a harness that holds no
 * gate (`holdsNoGate`) runs only where no gate applies. Asked at every open, so a revival, a
 * reopen, a boot, an adoption, a model switch or a lowered charter can't bring one back under a
 * gate it can't hold. A plain thread, a dream and every other harness are left to their policy.
 */
export const gatedRoleRefusal = <M extends Pick<ModelRef, "agent">>(
  thread: Pick<Thread, "role" | "spawnedBy"> & { readonly model: M },
  gate: OutwardGate | undefined,
  hooked: boolean,
): string | undefined => {
  if (gate === undefined || !holdsNoGate(thread.model.agent)) return undefined;
  const orchestrator = thread.role === "orchestrator";
  if (!orchestrator && thread.spawnedBy === undefined) return undefined;
  const name = AGENT_NAMES[thread.model.agent];
  const who = orchestrator ? "a workspace's orchestrator" : "a worker";
  const why = noGateWhy(thread.model.agent);
  return hooked
    ? `${name} can't run as ${who} on this server: its host's policy asks before actions leave the machine, whatever the workspace's autonomy. ${why} Switch this thread to Claude Code or Codex.`
    : `${name} runs as ${who} only with pushes and merges set to Allow, and this thread would open under the outward approval gate. ${why} Set the workspace's pushes and merges to Allow, ${orchestrator ? "" : "detach this thread, "}or switch it to Claude Code or Codex.`;
};

/**
 * `gatedRoleRefusal` under the decision hook, weighed before `thread` takes its role (an adoption,
 * a model change, a reopen) rather than only at its open, as a spawn weighs it: why it can't hold
 * that role on this server while `hookOn` says the hook is on.
 */
export const hookedRoleRefusal = (
  thread: Pick<Thread, "role" | "spawnedBy" | "model">,
  hookOn: Effect.Effect<boolean>,
): Effect.Effect<string | undefined> =>
  holdsNoGate(thread.model.agent)
    ? Effect.map(hookOn, (on) => (on ? gatedRoleRefusal(thread, "all", true) : undefined))
    : Effect.succeed(undefined);

/** A fresh switch and its preview must both refuse before the outgoing checkpoint. */
export const orchestratorGateRefusal = (
  model: Pick<ModelRef, "agent">,
  gate: OutwardGate | undefined,
  hookOn: Effect.Effect<boolean>,
) =>
  holdsNoGate(model.agent)
    ? Effect.map(hookOn, (hooked) =>
        gatedRoleRefusal({ role: "orchestrator", model }, hooked ? "all" : gate, hooked),
      )
    : Effect.succeed(undefined);

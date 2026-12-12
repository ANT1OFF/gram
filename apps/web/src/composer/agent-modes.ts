import type { AgentKind, PermissionMode } from "@gram/contracts";

import { MODE_OPTIONS } from "./options";
import type { PickerOption } from "./picker";

/**
 * Whether `agent` runs `mode`. GitHub Copilot has no Auto or Don't ask in Gram: its session refuses
 * them, and a plan approved into one goes on in Ask. An agent not known yet runs every mode.
 */
export const runsMode = (agent: AgentKind | undefined, mode: PermissionMode): boolean =>
  agent !== "copilot" || (mode !== "auto" && mode !== "dontAsk");

/** The modes the pickers offer for `agent`. Kept out of the first paint: only lazy views ask. */
export const modesOf = (agent: AgentKind | undefined): readonly PickerOption<PermissionMode>[] =>
  MODE_OPTIONS.filter((option) => runsMode(agent, option.value));

/** The mode a thread set to `mode` runs in on `agent`: one it doesn't run is Ask. */
export const modeOn = (agent: AgentKind | undefined, mode: PermissionMode): PermissionMode =>
  runsMode(agent, mode) ? mode : "default";

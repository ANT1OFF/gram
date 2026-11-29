import * as Schema from "effect/Schema";

/**
 * How a provider's policy lets workers be packed (`choices.sharing.packing.modes`, docs/EMBEDDING.md):
 * `follow-use`, packed by how much a machine uses (what `shared` asks for), or `dedicated`, one
 * worker per machine. `shared`, packed by count alone, is read as allowing sharing too.
 */
export const ProviderPackingMode = /* @__PURE__ */ Schema.Literals([
  "dedicated",
  "follow-use",
  "shared",
]);
export type ProviderPackingMode = typeof ProviderPackingMode.Type;

/**
 * What a person's provider allows for packing their workers, as its policy says it: the modes
 * (never empty), the one it packs by when nothing says, and the most workers on one machine.
 */
export const WorkerPackingAllowance = /* @__PURE__ */ Schema.Struct({
  modes: Schema.Array(ProviderPackingMode),
  default: Schema.optionalKey(ProviderPackingMode),
  workersPerMachine: Schema.optionalKey(Schema.Int),
});
export type WorkerPackingAllowance = typeof WorkerPackingAllowance.Type;

/** A way a worker may be placed, as a spawn or a workspace's default asks for it. */
export type PackingPick = "orchestrator" | "own" | "exclusive" | "dedicated" | "shared";

/**
 * Whether a provider's `allowance` lets a worker be placed so. None said: all are. A worker on
 * its orchestrator's machine, on a machine of its own (`own`: one that takes further workers only
 * where sharing is allowed, `packingCap`) or on one never shared (`exclusive`) always is;
 * `shared` needs sharing allowed, and `dedicated` needs `dedicated`.
 */
export const packingAllowed = (
  allowance: Pick<WorkerPackingAllowance, "modes"> | undefined,
  pick: PackingPick,
): boolean => {
  if (allowance === undefined) return true;
  if (pick === "dedicated") return allowance.modes.includes("dedicated");
  return pick !== "shared" || sharingAllowed(allowance);
};

/** Whether a provider's `allowance` lets several workers share a machine. */
export const sharingAllowed = (allowance: Pick<WorkerPackingAllowance, "modes">): boolean =>
  allowance.modes.includes("follow-use") || allowance.modes.includes("shared");

/**
 * The most workers a provider's `allowance` lets one machine carry: one where sharing isn't
 * allowed, else its `workersPerMachine`. Undefined: it bounds nothing.
 */
export const packingCap = (allowance: WorkerPackingAllowance | undefined): number | undefined =>
  allowance === undefined ? undefined : sharingAllowed(allowance) ? allowance.workersPerMachine : 1;

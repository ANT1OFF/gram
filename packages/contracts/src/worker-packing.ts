import * as Schema from "effect/Schema";

/**
 * How tightly a worker with a hosted machine is packed:
 *
 * - `own`: a machine started for it. Another worker is placed there only by naming it.
 * - `exclusive`: a machine started for it that is never shared, for work that reads what outsiders
 *   wrote.
 * - `dedicated`: a machine started for it that carries one worker at a time: another is placed
 *   there, by naming it, only once it stands empty.
 * - `shared`: one of its orchestrator's shared machines, with other workers up to the cap.
 * - `named`: a machine its orchestrator named, which another worker already had.
 */
export const WorkerPacking = Schema.Literals(["own", "exclusive", "dedicated", "shared", "named"]);
export type WorkerPacking = typeof WorkerPacking.Type;

/**
 * How a worker is packed as its ledger row says it, which joined machines' hosts are sent and
 * read: the packings of `WorkerPacking` from before `dedicated`, which reads as `own` (a machine of
 * its own) there (`ledgerPackingOf`).
 */
export const LedgerPacking = Schema.Literals(["own", "exclusive", "shared", "named"]);
export type LedgerPacking = typeof LedgerPacking.Type;

export const ledgerPackingOf = (packing: WorkerPacking): LedgerPacking =>
  packing === "dedicated" ? "own" : packing;

/** The most workers a workspace may put on one machine, whatever its provider allows. */
export const WORKERS_PER_MACHINE_MAX = 8;
/** The cap on a machine whose provider says nothing of how many workers it is for. */
export const WORKERS_PER_MACHINE_DEFAULT = 4;

/**
 * How a provider's policy lets workers be packed (`choices.sharing.packing.modes`, docs/EMBEDDING.md):
 * `follow-use`, packed by how much a machine uses (what `shared` asks for), or `dedicated`, one
 * worker per machine. `shared`, packed by count alone, is read as allowing sharing too.
 */
export const ProviderPackingMode = Schema.Literals(["dedicated", "follow-use", "shared"]);
export type ProviderPackingMode = typeof ProviderPackingMode.Type;

/**
 * What a person's provider allows for packing their workers, as its policy says it: the modes
 * (never empty), the one it packs by when nothing says, and the most workers on one machine.
 */
export const WorkerPackingAllowance = Schema.Struct({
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

import * as Schema from "effect/Schema";

/**
 * How a worker is packed as its ledger row says it, which joined machines' hosts are sent and
 * read: the packings of `WorkerPacking` from before `dedicated`, which reads as `own` (a machine of
 * its own) there (`ledgerPackingOf`).
 */
export const LedgerPacking = Schema.Literals(["own", "exclusive", "shared", "named"]);
export type LedgerPacking = typeof LedgerPacking.Type;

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
export const WorkerPacking = /* @__PURE__ */ Schema.Literals([
  ...LedgerPacking.literals,
  "dedicated",
]);
export type WorkerPacking = typeof WorkerPacking.Type;

export const ledgerPackingOf = (packing: WorkerPacking): LedgerPacking =>
  packing === "dedicated" ? "own" : packing;

/** The most workers a workspace may put on one machine, whatever its provider allows. */
export const WORKERS_PER_MACHINE_MAX = 8;
/** The cap on a machine whose provider says nothing of how many workers it is for. */
export const WORKERS_PER_MACHINE_DEFAULT = 4;

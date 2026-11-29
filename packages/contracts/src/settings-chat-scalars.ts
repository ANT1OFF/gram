import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { WORKERS_PER_MACHINE_MAX } from "./worker-packing.ts";
import {
  HeavySteps,
  heavyStepsOf,
  type OrchestratorCharter,
  PauseAtLimitPct,
  WorkerPackingDefault,
  workerPackingOf,
  WorkersPerMachine,
} from "./workspaces.ts";

const SCALARS: Readonly<
  Record<
    string,
    {
      readonly schema: Schema.Codec<unknown, unknown>;
      readonly expected: string;
      readonly unset?: unknown;
    }
  >
> = {
  "workspace.pauseAtLimitPct": {
    schema: PauseAtLimitPct,
    expected: "expected a whole percent from 1 to 100, or null for never",
  },
  "workspace.workerPacking": {
    schema: WorkerPackingDefault,
    expected: `expected one of ${WorkerPackingDefault.literals.join(", ")}, or null for orchestrator`,
    unset: "orchestrator",
  },
  "workspace.workersPerMachine": {
    schema: WorkersPerMachine,
    expected: `expected a whole number from 1 to ${WORKERS_PER_MACHINE_MAX}, or null for what the machine's provider allows`,
  },
  "workspace.heavySteps": {
    schema: HeavySteps,
    expected: "expected takeTurns or grow, or null for takeTurns",
    unset: "takeTurns",
  },
};

/**
 * One of the charter keys `settings_propose` takes one number or one word for, decoded: the value
 * to store, `undefined` to clear the field (`null`, or the value that means the same), or what
 * was expected instead.
 */
export const decodeCharterScalar = (
  key: string,
  value: unknown,
):
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly expected: string } => {
  const scalar = SCALARS[key];
  if (scalar === undefined) return { ok: false, expected: "isn't a setting" };
  if (value === null || (scalar.unset !== undefined && value === scalar.unset))
    return { ok: true, value: undefined };
  const decoded = Schema.decodeUnknownResult(scalar.schema, {
    onExcessProperty: "error",
  })(value);
  return Result.isFailure(decoded)
    ? { ok: false, expected: scalar.expected }
    : { ok: true, value: decoded.success };
};

/** The catalogue rows for where a workspace's workers run: each key, its label and how it reads. */
export const PACKING_ROWS: ReadonlyArray<{
  readonly key: string;
  readonly label: string;
  readonly read: (charter: OrchestratorCharter | undefined) => unknown;
  readonly unset?: string;
}> = [
  {
    key: "workspace.workerPacking",
    label: "Where workers run by default",
    read: (charter) => (charter === undefined ? undefined : workerPackingOf(charter)),
  },
  {
    key: "workspace.workersPerMachine",
    label: "Most workers on one machine",
    read: (charter) => charter?.workersPerMachine,
    unset: "what the machine's provider allows",
  },
  {
    key: "workspace.heavySteps",
    label: "Heavy steps on a shared machine",
    read: (charter) => (charter === undefined ? undefined : heavyStepsOf(charter)),
  },
];

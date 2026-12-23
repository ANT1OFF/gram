import {
  embeddingOn,
  type HeavySteps,
  heavyStepsOf,
  heavyStepsSetOf,
  type OrchestratorCharter,
  type WorkerPackingDefault,
  workerPackingOf,
  type WorkspaceId,
} from "@gram/contracts";
import {
  packingAllowed,
  packingCap,
  WorkerPackingAllowance,
} from "@gram/contracts/worker-packing-allowance";
import { useQuery } from "@tanstack/react-query";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { formatClockTime } from "@/lib/time";
import { useApi } from "@/api/context";
import { useServerSettings } from "@/settings-sync/store";

import { OptionGroup, SettingRow } from "./fields";
import {
  withHeavySteps,
  withWorkerPacking,
  withWorkersPerMachine,
} from "./workspace-settings-model";

const PACKING_CHOICES: ReadonlyArray<{ value: WorkerPackingDefault; label: string }> = [
  { value: "orchestrator", label: "Its machine" },
  { value: "shared", label: "Shared" },
  { value: "own", label: "One each" },
  { value: "dedicated", label: "Dedicated" },
];

const PACKING_SAVED: Readonly<Record<WorkerPackingDefault, string>> = {
  orchestrator: "Workers run on the orchestrator's machine",
  shared: "Workers share hosted machines",
  own: "Each worker gets a hosted machine",
  dedicated: "Each worker gets a dedicated hosted machine",
};

const HEAVY_CHOICES: ReadonlyArray<{ value: HeavySteps; label: string }> = [
  { value: "takeTurns", label: "Take turns" },
  { value: "grow", label: "Grow" },
];

const HEAVY_SAVED: Readonly<Record<HeavySteps, string>> = {
  takeTurns: "Heavy steps on a shared machine take turns",
  grow: "A shared machine grows for heavy steps at once",
};

const NOT_ALLOWED = "Your organisation doesn't allow it";

const decodeAllowance = Schema.decodeUnknownOption(WorkerPackingAllowance);

const CAP_CHOICES = [
  { value: "provider", label: "Its own" },
  { value: "1", label: "1" },
  { value: "2", label: "2" },
  { value: "4", label: "4" },
  { value: "8", label: "8" },
] as const;

type CapChoice = "provider" | `${number}`;

/**
 * Per workspace: where a worker runs when the orchestrator names no machine for it, and the most
 * workers one hosted machine carries. Shown only with the hosted features on, where a worker can
 * have a hosted machine at all. Unset, nothing differs from before: a worker runs on its
 * orchestrator's machine, and a machine's own cap applies.
 */
export function WorkerPackingField({
  workspaceId,
  charter,
  disabled,
  onChange,
}: {
  workspaceId: WorkspaceId;
  charter: OrchestratorCharter;
  disabled: boolean;
  onChange: (charter: OrchestratorCharter, title: string) => void;
}) {
  const api = useApi();
  const hosted = useServerSettings((s) => s.settings !== undefined && embeddingOn(s.settings));
  const { data } = useQuery({
    queryKey: ["workerPacking", workspaceId],
    queryFn: () => api.workerPackingAllowance(workspaceId),
    enabled: hosted,
    retry: false,
  });
  if (!hosted) return null;
  const allowance = Option.getOrUndefined(decodeAllowance(data));
  const packing = workerPackingOf(charter);
  const packingOptions = PACKING_CHOICES.map((choice) =>
    packingAllowed(allowance, choice.value) ? choice : { ...choice, disabledReason: NOT_ALLOWED },
  );
  const most = packingCap(allowance);
  const cap = charter.workersPerMachine;
  const capValue: CapChoice = cap === undefined ? "provider" : `${cap}`;
  const heavy = heavyStepsOf(charter);
  const heavySet = heavyStepsSetOf(charter);
  const capOptions = (
    CAP_CHOICES.some((choice) => choice.value === capValue)
      ? CAP_CHOICES
      : [...CAP_CHOICES, { value: capValue, label: String(cap) }]
  ).map((choice) =>
    most === undefined || choice.value === "provider" || Number(choice.value) <= most
      ? choice
      : { ...choice, disabledReason: `Your organisation allows at most ${most}` },
  );
  return (
    <>
      <div data-testid="worker-packing" data-value={packing}>
        <SettingRow
          label="Workers run on"
          description="Workers on a shared machine can read each other's files."
          learnMore="Where a worker runs when the orchestrator names no machine for it. On a shared machine it starts in seconds."
          keywords={["hosted", "machine", "sandbox", "shared", "pack", "packing", "workers"]}
        >
          <OptionGroup
            label="Workers run on"
            options={packingOptions}
            value={packing}
            disabled={disabled}
            onChange={(choice) =>
              onChange(withWorkerPacking(charter, choice), PACKING_SAVED[choice])
            }
          />
        </SettingRow>
      </div>
      <div data-testid="workers-per-machine" data-value={capValue}>
        <SettingRow
          label="Workers per machine"
          description="At most this many, or fewer if the machine is small."
          keywords={["hosted", "machine", "cap", "shared", "pack", "packing", "workers"]}
        >
          <OptionGroup
            label="Workers per machine"
            options={capOptions}
            value={capValue}
            disabled={disabled}
            onChange={(choice) =>
              onChange(
                withWorkersPerMachine(charter, choice === "provider" ? undefined : Number(choice)),
                choice === "provider"
                  ? "A machine carries what its size allows"
                  : `At most ${choice} worker${choice === "1" ? "" : "s"} on one machine`,
              )
            }
          />
        </SettingRow>
      </div>
      <div data-testid="heavy-steps" data-value={heavy}>
        <SettingRow
          label="Heavy steps"
          description="Builds and tests on a shared machine wait their turn, or it grows, which costs more."
          learnMore="A shared machine runs one full check, build or test run at a time (two at 16 GB), since one can take a third of its memory."
          keywords={["hosted", "machine", "shared", "memory", "build", "check", "test", "xlarge"]}
          {...(heavySet?.by === "orchestrator"
            ? {
                hint: `Set by the orchestrator at ${formatClockTime(heavySet.at)}${heavySet.reason === undefined ? "" : `: ${heavySet.reason}`}`,
              }
            : {})}
        >
          <OptionGroup
            label="Heavy steps"
            options={HEAVY_CHOICES}
            value={heavy}
            disabled={disabled}
            onChange={(choice) => onChange(withHeavySteps(charter, choice), HEAVY_SAVED[choice])}
          />
        </SettingRow>
      </div>
    </>
  );
}

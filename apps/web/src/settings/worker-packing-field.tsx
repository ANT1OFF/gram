import {
  embeddingOn,
  type OrchestratorCharter,
  workerPackingOf,
  type WorkspaceId,
} from "@gram/contracts";
import {
  packingAllowed,
  sharingAllowed,
  WorkerPackingAllowance,
} from "@gram/contracts/worker-packing-allowance";
import { useQuery } from "@tanstack/react-query";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useApi } from "@/api/context";
import { useServerSettings } from "@/settings-sync/store";
import { withWorkerPacking } from "./workspace-settings-model";
import { WorkerMachinesRow } from "./worker-machines-row";

const decodeAllowance = Schema.decodeUnknownOption(WorkerPackingAllowance);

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
  const { data, isPending } = useQuery({
    queryKey: ["workerPacking", workspaceId],
    queryFn: () => api.workerPackingAllowance(workspaceId),
    enabled: hosted,
    retry: false,
  });
  if (!hosted || isPending) return null;
  const allowance = Option.getOrUndefined(decodeAllowance(data));
  if (allowance?.modes.length === 0) return null;
  const packing = workerPackingOf(charter, allowance);
  return (
    <div data-testid="worker-packing" data-value={packing}>
      <WorkerMachinesRow
        value={packing === "own" ? "dedicated" : packing}
        fixed={
          allowance !== undefined &&
          (!sharingAllowed(allowance) ||
            (packing === "shared" && !packingAllowed(allowance, "dedicated")))
        }
        disabled={disabled}
        onChange={(choice) => {
          const next =
            choice === "dedicated" && !packingAllowed(allowance, choice) ? "own" : choice;
          onChange(
            withWorkerPacking(charter, next),
            choice === "shared"
              ? "Workers share hosted machines"
              : "Each worker gets a hosted machine",
          );
        }}
      />
    </div>
  );
}

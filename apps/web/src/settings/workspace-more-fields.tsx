import type { OrchestratorCharter, WorkspaceState } from "@gram/contracts";
import type { useWorkspaceChanges } from "./workspace-actions";
import { SETTINGS_CARD } from "./settings-group";
import { AutomaticDreamField } from "./automatic-dream-field";
import { WorkspaceBrowserFields } from "./workspace-browser-field";
import { WorkspaceConnectorsField } from "./workspace-connectors-field";

export function WorkspaceMoreFields({
  state,
  changes,
}: {
  state: WorkspaceState;
  changes: ReturnType<typeof useWorkspaceChanges>;
}) {
  const { workspace } = state;
  const charter = changes.charter ?? state.charter;
  const save = (next: OrchestratorCharter, title: string) => changes.saveCharter(next, title);
  return (
    <div className={SETTINGS_CARD}>
      <WorkspaceConnectorsField
        charter={charter}
        disabled={changes.busy}
        onChange={(next) =>
          new Promise<void>((resolve, reject) => {
            void changes
              .saveCharter(next, "Connectors saved", (message) => reject(new Error(message)))
              .then(resolve);
          })
        }
      />
      <WorkspaceBrowserFields
        charter={charter}
        disabled={changes.busy}
        onChange={(next) =>
          new Promise<void>((resolve, reject) => {
            void changes
              .saveCharter(next, "Browser limits saved", (message) => reject(new Error(message)))
              .then(resolve);
          })
        }
      />
      <AutomaticDreamField
        workspaceId={workspace.id}
        charter={charter}
        disabled={changes.busy}
        onChange={(next) => void save(next, "Memory update setting saved")}
      />
    </div>
  );
}

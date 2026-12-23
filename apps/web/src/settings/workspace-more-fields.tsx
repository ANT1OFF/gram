import { AutomaticDreamField } from "./automatic-dream-field";
import { SettingsGroup } from "./settings-group";
import { WorkspaceBrowserFields } from "./workspace-browser-field";
import { WorkspaceConnectorsField } from "./workspace-connectors-field";
import type { SectionProps } from "./workspace-sections";

export function WorkspaceConnectorsSection({ state, changes, brief }: SectionProps) {
  const charter = changes.charter ?? state.charter;
  return (
    <SettingsGroup
      label="Connectors"
      description={brief ? undefined : "The servers, sites and apps its agents may use."}
      keywords={["mcp", "browser", "sites", "apps"]}
    >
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
    </SettingsGroup>
  );
}

export function WorkspaceMemorySection({ state, changes, brief }: SectionProps) {
  return (
    <SettingsGroup
      label="Memory"
      description={brief ? undefined : "When its memory updates by itself."}
      keywords={["dream", "memory update"]}
    >
      <AutomaticDreamField
        workspaceId={state.workspace.id}
        charter={changes.charter ?? state.charter}
        disabled={changes.busy}
        onChange={(next) => void changes.saveCharter(next, "Memory update setting saved")}
      />
    </SettingsGroup>
  );
}

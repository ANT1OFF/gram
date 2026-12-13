import { autonomyOf, type MergeDefault, type OrchestratorCharter } from "@gram/contracts";

import { usePersonMerges } from "@/embed/store";
import { MergeDefaultChoice } from "@/new-thread/merge-default-choice";

import { Field } from "./fields";
import { withMergeDefault } from "./workspace-settings-model";

const SAVED: Readonly<Record<MergeDefault, string>> = {
  whenReady: "Workers' pull requests merge when ready",
  orchestrator: "The orchestrator decides which pull requests merge",
  ask: "Each pull request asks you before it merges",
};

/** When a worker's pull request merges at full autonomy; below it, every merge asks the user. */
export function MergeDefaultField({
  charter,
  disabled,
  onChange,
}: {
  charter: OrchestratorCharter;
  disabled: boolean;
  onChange: (charter: OrchestratorCharter, title: string) => void;
}) {
  const personMerges = usePersonMerges();
  if (personMerges || autonomyOf(charter) !== "full") return null;
  return (
    <Field
      label="Workers' pull requests merge"
      description="A held one waits; the merge policy and required checks still apply."
      keywords={["merge", "auto-merge", "merge when ready", "hold", "full auto"]}
    >
      <MergeDefaultChoice
        value={charter.mergeDefault}
        disabled={disabled}
        heading={false}
        onChange={(next) => onChange(withMergeDefault(charter, next), SAVED[next])}
      />
    </Field>
  );
}

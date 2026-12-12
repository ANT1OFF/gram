import { autonomyOf, type OrchestratorCharter } from "@gram/contracts";

import { Toggle } from "./fields";
import { withMergeDefault } from "./workspace-settings-model";

/**
 * Whether a worker's pull request merges once it is ready without anyone arming it, at full
 * autonomy. Off leaves it to the orchestrator and its workers, as before.
 */
export function MergeDefaultField({
  charter,
  disabled,
  onChange,
}: {
  charter: OrchestratorCharter;
  disabled: boolean;
  onChange: (charter: OrchestratorCharter, title: string) => void;
}) {
  const on = charter.mergeDefault === "whenReady";
  const full = autonomyOf(charter) === "full";
  return (
    <div data-testid="merge-default" data-value={on ? "on" : "off"}>
      <Toggle
        label="Merge workers' pull requests when ready"
        description={
          full
            ? "Gram sets each one to merge as it opens, unless the orchestrator or worker holds it with a reason."
            : "Applies at full autonomy; below it, every merge asks you."
        }
        keywords={["merge", "auto-merge", "merge when ready", "hold", "full auto"]}
        learnMore={
          <p>
            A held pull request waits, and the hold and its reason show on its row. The merge review
            policy, required checks and GitHub's rules still decide when it merges. Only pull
            requests Gram would merge without asking you are set: open, not drafts, not from a fork,
            and opened by your account or a bot.
          </p>
        }
        checked={on}
        disabled={disabled}
        onChange={(next) =>
          onChange(
            withMergeDefault(charter, next),
            next
              ? "Workers' pull requests merge when ready"
              : "The orchestrator decides which pull requests merge",
          )
        }
      />
    </div>
  );
}

import type { MergeDefault } from "@gram/contracts";

import { usePersonMerges } from "@/embed/store";
import { OptionGroup } from "@/settings/fields";

const OPTIONS: readonly { value: MergeDefault; label: string; description: string }[] = [
  {
    value: "whenReady",
    label: "When ready",
    description: "By themselves once green, unless held.",
  },
  {
    value: "orchestrator",
    label: "When set to",
    description: "When the orchestrator or a worker arms one.",
  },
  { value: "ask", label: "When you say", description: "Each one asks you first." },
];

/**
 * When a worker's pull request merges at full autonomy, one plain line each. Nothing where agents
 * never merge (`machines.merges: "person"`), since every merge is then the user's.
 */
export function MergeDefaultChoice({
  value,
  onChange,
  disabled = false,
  heading = true,
}: {
  value: MergeDefault | undefined;
  onChange: (value: MergeDefault) => void;
  disabled?: boolean;
  /** Off where a settings row already names it. */
  heading?: boolean;
}) {
  const current = value ?? "orchestrator";
  if (usePersonMerges()) return null;
  return (
    <div data-testid="merge-default" data-value={current} className="flex flex-col gap-2">
      {heading && (
        <span aria-hidden className="text-meta font-medium text-muted-foreground">
          Workers' pull requests merge
        </span>
      )}
      <OptionGroup<MergeDefault>
        label="Workers' pull requests merge"
        options={OPTIONS.map((option) => ({ ...option, testId: `merge-default-${option.value}` }))}
        value={current}
        onChange={onChange}
        disabled={disabled}
      />
    </div>
  );
}

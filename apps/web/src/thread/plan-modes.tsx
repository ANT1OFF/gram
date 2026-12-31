import type { PermissionMode } from "@gram/contracts";

import { cn } from "@/lib/utils";

/** A mode a plan can start in once approved, with what it lets the agent do. */
interface PlanMode {
  readonly mode: PermissionMode;
  readonly label: string;
  readonly hint: string;
}

export const PLAN_MODES: readonly PlanMode[] = [
  { mode: "acceptEdits", label: "Allow edits", hint: "Edits apply; commands still ask" },
  { mode: "auto", label: "Auto", hint: "The agent decides what needs approval" },
  { mode: "default", label: "Ask", hint: "Ask before edits and commands" },
  { mode: "bypassPermissions", label: "Allow all", hint: "Never ask" },
];

/** The plan card's choice of the mode the approved plan starts in. */
export function PlanModeChoice({
  mode,
  onChange,
}: {
  mode: PermissionMode;
  onChange: (mode: PermissionMode) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Mode after approval"
      className="mt-3 grid grid-cols-2 gap-1.5"
    >
      {PLAN_MODES.map((option) => (
        <button
          key={option.mode}
          type="button"
          role="radio"
          aria-checked={mode === option.mode}
          onClick={() => onChange(option.mode)}
          className={cn(
            "rounded-(--radius-sm) border border-border px-2 py-1 text-left",
            mode === option.mode && "border-primary bg-primary/10",
          )}
        >
          <span className="block text-reading">{option.label}</span>
          <span className="block text-meta text-muted-foreground">{option.hint}</span>
        </button>
      ))}
    </div>
  );
}

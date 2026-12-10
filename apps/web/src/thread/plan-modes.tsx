import type { AgentKind, PermissionMode } from "@gram/contracts";

import { runsMode } from "@/composer/agent-modes";
import { cn } from "@/lib/utils";

/** A mode a plan can start in once approved, with what it lets the agent do. */
export interface PlanMode {
  readonly mode: PermissionMode;
  readonly label: string;
  readonly hint: string;
}

const PLAN_MODES: readonly PlanMode[] = [
  { mode: "acceptEdits", label: "Accept edits", hint: "Edits apply; commands still ask" },
  { mode: "auto", label: "Auto", hint: "The agent decides what needs approval" },
  { mode: "default", label: "Ask", hint: "Ask before edits and commands" },
  { mode: "bypassPermissions", label: "Bypass", hint: "Never ask" },
];

/** The modes the plan card offers for `agent`: only those it runs. */
export const planModesOf = (agent: AgentKind | undefined): readonly PlanMode[] =>
  PLAN_MODES.filter((option) => runsMode(agent, option.mode));

/** The plan card's choice of the mode the approved plan starts in. */
export function PlanModeChoice({
  modes,
  mode,
  onChange,
}: {
  modes: readonly PlanMode[];
  mode: PermissionMode;
  onChange: (mode: PermissionMode) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Mode after approval"
      className="mt-3 grid grid-cols-2 gap-1.5"
    >
      {modes.map((option) => (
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

import { Button } from "@/components/ui/button";
import { useWorkspacesQuery } from "@/orchestration/use-orchestration";

import { useCompanionHost } from "./companion-host";
import { hostedChoice, hostedName, pickOf } from "./companion-hosted";
import { useHostedTargetsSettled } from "./companion-hosted-store";
import { useCompanion } from "./companion-store";
import { leaveCompanion } from "./desktop-companion";

/** The chat while there is no one to talk to: the companions in reach, and the way to a workspace. */
export function NoOne() {
  const host = useCompanionHost();
  const setHosted = useCompanion((s) => s.setHosted);
  const { settled } = useWorkspacesQuery();
  const { targets, settled: looked } = useHostedTargetsSettled();
  if (!settled || !looked) return null;
  return (
    <div
      data-testid="companion-none"
      className="flex flex-col items-start gap-2 text-body text-muted-foreground"
    >
      <span>
        {targets.length === 0
          ? "There is no one to talk to yet. Add a workspace, and its orchestrator answers here."
          : "Pick who answers here."}
      </span>
      {targets.map((target) => (
        <Button
          key={hostedChoice(target)}
          type="button"
          size="sm"
          variant="outline"
          onClick={() => setHosted(pickOf(target))}
        >
          {hostedName(target)}
        </Button>
      ))}
      <Button
        type="button"
        size="sm"
        variant={targets.length === 0 ? "outline" : "ghost"}
        onClick={() =>
          host === "window" ? leaveCompanion() : useCompanion.getState().setSetupOpen(true)
        }
      >
        {host === "window" ? "Open Gram to add a workspace" : "Add a workspace"}
      </Button>
    </div>
  );
}

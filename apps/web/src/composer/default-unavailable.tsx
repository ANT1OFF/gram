import { TriangleAlert } from "lucide-react";

import { agentLabel } from "@/agents/agent-display";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

import type { AgentChoice } from "./agent-fields";

/** The `/new` toolbar's warning that the default model can't run here, with the one it uses instead. */
export function DefaultUnavailable({ why, choice }: { why: string; choice: AgentChoice }) {
  const words = `Your default model can't run here: ${why}. This chat uses ${agentLabel(choice.agent)} ${choice.model}.`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            tabIndex={0}
            aria-label={words}
            data-testid="draft-default-unavailable"
            className="flex size-8 items-center justify-center rounded-md text-warning outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        }
      >
        <TriangleAlert aria-hidden className="size-icon-row" />
      </TooltipTrigger>
      <TooltipContent role="tooltip" className="max-w-sm">
        {words}
      </TooltipContent>
    </Tooltip>
  );
}

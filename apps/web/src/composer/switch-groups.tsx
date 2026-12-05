import type { ThreadId } from "@gram/contracts";

import { AgentIcon, agentLabel } from "@/agents/agent-display";
import { switchGroupHead } from "@/thread/agent-switch-model";
import { useSwitchOffers } from "@/thread/use-switch-offer";

import type { GroupHeads } from "./model-picker";
import type { PickerOption } from "./picker";
import { switchChoices } from "./switch-choices";

/**
 * The chip's groups for every agent the thread can move to, after the current agent's: their rows
 * (`switchChoices`) and each group's heading, which says the pick moves the thread and, greyed, why
 * it can't now.
 */
export function useSwitchGroups(threadId: ThreadId): {
  readonly options: PickerOption<string>[];
  readonly heads: GroupHeads;
} {
  const targets = useSwitchOffers(threadId);
  const options: PickerOption<string>[] = [];
  const heads: Record<string, GroupHeads[string]> = {};
  for (const { offer, models } of targets) {
    const group = agentLabel(offer.to);
    const rows = switchChoices({
      offer,
      models,
      group,
      icon: <AgentIcon agent={offer.to} className="size-icon-row" />,
    });
    if (rows.length === 0) continue;
    options.push(...rows);
    heads[group] = {
      mark: <AgentIcon agent={offer.to} className="size-icon-chip" />,
      ...switchGroupHead(offer),
    };
  }
  return { options, heads };
}

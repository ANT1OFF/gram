import { supersededModels, type AgentKind, type AgentModel } from "@gram/contracts";
import type { ReactNode } from "react";

import { switchValue, type SwitchOffer } from "@/thread/agent-switch-model";

import type { PickerOption } from "./picker";

/**
 * Another agent's rows in the chip, listed under the current agent's as a move whenever the thread
 * offers it, the orchestrator's included, so searching the chip for that agent's model finds it: each
 * model it lists, greyed when the move can't happen now, or a heading alone while it lists none. A
 * pick there opens the move's sheet; it never sets the model itself.
 */
export const switchChoices = (input: {
  readonly offer: SwitchOffer;
  readonly models: readonly AgentModel[] | undefined;
  readonly group: string;
  readonly icon: ReactNode;
}): PickerOption<string>[] => {
  const { offer, models, group, icon } = input;
  if (!offer.offered) return [];
  const to: AgentKind = offer.to;
  const superseded = supersededModels(models ?? []);
  const row = (id: string, label: string): PickerOption<string> => ({
    ...(superseded.has(id) ? { legacy: true } : {}),
    value: switchValue(to, id),
    label: `${label}…`,
    group,
    icon,
    opens: true,
    disabled: offer.refusal !== undefined,
  });
  return models !== undefined && models.length > 0
    ? models.map((m) => row(m.id, m.displayName))
    : [{ ...row("", group), headingOnly: true }];
};

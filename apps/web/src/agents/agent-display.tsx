import type { AgentKind } from "@gram/contracts";
import { Bot, Plug } from "lucide-react";
import type { ComponentType } from "react";

import { lazyPart } from "@/lib/lazy-part";
import { cn } from "@/lib/utils";

import { AGENT_LABEL, agentLabel, isAgentKind } from "./agent-label";
import {
  type AgentMarkProps,
  AntigravityMark,
  ClaudeMark,
  GrokMark,
  OpenAiMark,
  OpenCodeMark,
} from "./agent-marks";

export { agentLabel } from "./agent-label";

export interface AgentDisplay {
  readonly label: string;
  readonly icon: ComponentType<AgentMarkProps>;
  /** Its provider's brand colour (`provider-*`), which its mark wears wherever it is drawn. */
  readonly tone: string;
}

const copilotMark = lazyPart(() => import("./copilot-mark"));

function CopilotIcon(props: AgentMarkProps) {
  const Mark = copilotMark.useModule(true)?.CopilotMark ?? Bot;
  return <Mark {...props} />;
}

/** How each agent is named (`AGENT_LABEL`) and drawn: pane headers, sidebar rows, pickers, ⌘K and resume. */
export const AGENT_DISPLAY: Readonly<Record<AgentKind, AgentDisplay>> = {
  claude: { label: AGENT_LABEL.claude, icon: ClaudeMark, tone: "text-provider-anthropic" },
  codex: { label: AGENT_LABEL.codex, icon: OpenAiMark, tone: "text-provider-openai" },
  opencode: { label: AGENT_LABEL.opencode, icon: OpenCodeMark, tone: "text-foreground" },
  grok: { label: AGENT_LABEL.grok, icon: GrokMark, tone: "text-foreground" },
  antigravity: {
    label: AGENT_LABEL.antigravity,
    icon: AntigravityMark,
    tone: "text-provider-google",
  },
  copilot: { label: AGENT_LABEL.copilot, icon: CopilotIcon, tone: "text-foreground" },
};

const displayOf = (agent: string): AgentDisplay | undefined =>
  isAgentKind(agent) ? AGENT_DISPLAY[agent] : undefined;

/**
 * An agent's mark, in its provider's brand colour: Claude's orange, OpenAI's black or white,
 * Google's blue. The colour says whose it is, never a status, and a `text-*` class in `className`
 * replaces it where a mark has to step back. Decorative next to its name; `labelled` where it
 * stands alone, so it is the name to a screen reader. A kind this build doesn't know gets a plug in
 * the text colour.
 */
export function AgentIcon({
  agent,
  className,
  labelled = false,
}: {
  agent: string;
  className?: string;
  labelled?: boolean;
}) {
  const display = displayOf(agent);
  const Icon = display?.icon ?? Plug;
  const naming = labelled
    ? { role: "img", "aria-label": agentLabel(agent) }
    : { "aria-hidden": true };
  return <Icon {...naming} className={cn("shrink-0", display?.tone, className)} />;
}

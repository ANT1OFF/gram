import type { GramUIMessage, SubagentUsageData } from "@gram/contracts";
import * as Predicate from "effect/Predicate";

import { formatCount } from "@/lib/format";

import { toolNameOf, type AnyToolPart, type ToolPartOf } from "./parts";

const SUBAGENTS = new Set(["Task", "Agent"]);

/** Whether a tool call started a subagent. */
export const startsSubagent = (part: AnyToolPart) => SUBAGENTS.has(toolNameOf(part));

/** Whether a call left a subagent working in the background. */
export const leftInBackground = (part: AnyToolPart): boolean =>
  part.state === "output-available" &&
  Predicate.hasProperty(part.output, "status") &&
  part.output.status === "async_launched";

/** Whether a subagent left in the background still works: as long as its own transcript streams. */
export const worksInBackground = (
  part: AnyToolPart,
  messages: readonly GramUIMessage[],
  streamingIds: ReadonlySet<string>,
): boolean =>
  leftInBackground(part) &&
  (messages.length === 0
    ? streamingIds.size > 0
    : messages.some((message) => streamingIds.has(message.id)));

/** Whether a subagent is at work, in the turn or in the background. */
export const subagentWorks = (
  part: AnyToolPart,
  messages: readonly GramUIMessage[],
  streamingIds: ReadonlySet<string>,
): boolean =>
  part.state === "input-streaming" ||
  part.state === "input-available" ||
  worksInBackground(part, messages, streamingIds);

/** The model a subagent answered with, or else the one it was asked to use. */
export const subagentModel = (
  part: ToolPartOf<"Task"> | ToolPartOf<"Agent">,
  messages: readonly GramUIMessage[],
) => messages.find((message) => message.metadata?.model)?.metadata?.model ?? part.input?.model;

/** "Opus" for any of its versions; another provider's model by its own name. */
export const modelFamily = (model: string): string => {
  const family = /(opus|sonnet|haiku|fable)/iu.exec(model)?.[1];
  return family === undefined ? model : family[0]!.toUpperCase() + family.slice(1).toLowerCase();
};

export const toolUses = (n: number) => `${n} tool ${n === 1 ? "use" : "uses"}`;

/** What a subagent has used so far: "3 tool uses · 12.4s · 8,120 tokens". */
export const usageCounts = (usage: SubagentUsageData) =>
  [
    usage.toolUses === undefined ? undefined : toolUses(usage.toolUses),
    usage.durationMs === undefined ? undefined : `${(usage.durationMs / 1000).toFixed(1)}s`,
    usage.totalTokens === undefined ? undefined : `${formatCount(usage.totalTokens)} tokens`,
  ]
    .filter((piece) => piece !== undefined)
    .join(" · ");

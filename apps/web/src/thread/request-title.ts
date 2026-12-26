import type { ApprovalRequest } from "@gram/contracts";

import { plainRequest } from "./plain-request";
import {
  browserAsk,
  limitPauseAsk,
  mcpServerProposal,
  settingsProposal,
  workspaceProposal,
} from "./request-model";

export const QUESTION_TITLE = "The agent has a question";
export const PLAN_TITLE = "Review the plan";

/** An approval's one question, as its card is titled. */
export function approvalTitle(request: ApprovalRequest): string {
  const pause = limitPauseAsk(request);
  if (pause !== undefined) return pause.lead;
  if (settingsProposal(request) !== undefined) return "Change Gram settings?";
  const workspace = workspaceProposal(request);
  if (workspace !== undefined)
    return `${workspace.action === "create" ? "Create" : "Change"} workspace “${workspace.workspace.name}”?`;
  const server = mcpServerProposal(request);
  if (server !== undefined)
    return `${server.action === "replace" ? "Replace" : "Add"} MCP server “${server.name}”?`;
  return browserAsk(request)?.title ?? plainRequest(request).asks;
}

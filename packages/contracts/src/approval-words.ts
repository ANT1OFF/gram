import type { ApprovalRequest } from "./domain.ts";
import { hidesText, revealHidden, valueHidesText } from "./reveal.ts";

/**
 * What an approval is about, as shown: the command for shells, the path for file tools, else the
 * input. A character that hides or reorders text shows as its marker (`revealHidden`), so what
 * reads here is what runs.
 */
export const approvalSubject = (request: Pick<ApprovalRequest, "input">): string => {
  const { input } = request;
  if (typeof input["command"] === "string") return revealHidden(input["command"]);
  if (typeof input["file_path"] === "string") return revealHidden(input["file_path"]);
  if (typeof input["url"] === "string") return revealHidden(input["url"]);
  return revealHidden(JSON.stringify(input));
};

/** Whether any of an approval's words (its input, description, title or tool) hide or reorder text. */
export const approvalHidesText = (
  request: Pick<ApprovalRequest, "input" | "description" | "title" | "displayName" | "warnings">,
): boolean =>
  valueHidesText(request.input) ||
  [request.description, request.title, request.displayName, ...(request.warnings ?? [])].some(
    (words) => words !== undefined && hidesText(words),
  );

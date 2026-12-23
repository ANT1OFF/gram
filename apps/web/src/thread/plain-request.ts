import {
  approvalSubject,
  plainApproval,
  revealHidden,
  type ApprovalRequest,
  type PlainApproval,
} from "@gram/contracts";

import {
  alwaysRules,
  appToolSummary,
  browserAsk,
  browserAskLine,
  REACH_WORD,
  type ApprovalDetailField,
} from "./request-model";

const told = new WeakMap<ApprovalRequest, PlainApproval>();

/** What `request` asks for in plain words, on every card, row and receipt that names it. */
export const plainRequest = (request: ApprovalRequest): PlainApproval => {
  const known = told.get(request);
  if (known !== undefined) return known;
  const line = browserAskLine(request);
  const plain =
    line === undefined
      ? plainApproval(request)
      : {
          asks: browserAsk(request)?.title ?? line,
          says: line,
          marks: [],
          more: "Show the full request",
        };
  told.set(request, plain);
  return plain;
};

/** The whole request behind that press: everything an Allow covers, every character shown. */
export interface WholeRequest {
  readonly kind: "request";
  readonly more: string;
  /** The exact command, path or address; without one, `fields` hold it all. */
  readonly subject?: string;
  readonly isCommand: boolean;
  readonly fields: readonly ApprovalDetailField[];
  /** Why the agent's own rules ask. */
  readonly reason?: string;
}

const SUBJECTS = ["command", "file_path", "url"] as const;

export const wholeRequest = (request: ApprovalRequest): WholeRequest => {
  const { input } = request;
  const key = SUBJECTS.find((each) => typeof input[each] === "string");
  return {
    kind: "request",
    more: plainRequest(request).more,
    ...(key !== undefined && { subject: approvalSubject(request) }),
    isCommand: key === "command",
    fields: [
      { label: "tool", value: revealHidden(request.toolName) },
      ...Object.entries(input).flatMap(([label, value]) =>
        label === key || value === undefined
          ? []
          : [
              {
                label: revealHidden(label),
                value: revealHidden(
                  typeof value === "string" ? value : JSON.stringify(value, null, 2),
                ),
              },
            ],
      ),
      ...(request.description === undefined || request.description === input["description"]
        ? []
        : [{ label: "the agent says", value: revealHidden(request.description) }]),
      ...(request.warnings ?? []).map((words, index, all) => ({
        label: all.length > 1 ? `warning ${index + 1}` : "warning",
        value: revealHidden(words),
      })),
    ],
    ...(request.decisionReason !== undefined && { reason: revealHidden(request.decisionReason) }),
  };
};

/** What answering an approval did, in the scope that was chosen. */
export interface ApprovalReceipt {
  readonly decision: "once" | "always" | "deny";
  /** "Allowed once", "Always allowed" or "Denied". */
  readonly label: string;
  /** What it answered: the rule(s) an "always" kept, else what the call does in plain words. */
  readonly subject: string;
  /** For an "always": how far it reaches and where it is kept. */
  readonly scope?: string | undefined;
}

export const approvalReceipt = (
  request: ApprovalRequest,
  decision: ApprovalReceipt["decision"],
): ApprovalReceipt => {
  const call =
    appToolSummary(request) === undefined ? plainRequest(request).says : request.displayName;
  if (decision === "deny") return { decision, label: "Denied", subject: call };
  if (decision === "once") return { decision, label: "Allowed once", subject: call };
  const rules = alwaysRules(request);
  const first = rules[0];
  const reaches = new Set(rules.map((rule) => rule.reach));
  const kept = new Set(rules.map((rule) => rule.kept));
  return {
    decision,
    label: "Always allowed",
    subject: rules.map((rule) => rule.rule).join(", ") || call,
    scope:
      first === undefined
        ? undefined
        : [
            reaches.size === 1 ? REACH_WORD[first.reach] : undefined,
            kept.size === 1 && first.kept !== undefined ? `saved in ${first.kept}` : undefined,
          ]
            .filter((part) => part !== undefined)
            .join(" · ") || undefined,
  };
};

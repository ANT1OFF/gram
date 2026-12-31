import type { AppToolClass } from "@gram/contracts";

/**
 * Safety classes: *read* and *self* tools run without a card, *crossThread* tools need
 * approval that may be remembered for the session, and *outward* tools need approval every time.
 * *outwardGated* tools raise their own card, so the registry lets them through.
 */
export const allowedWithoutApproval = (toolClass: AppToolClass): boolean =>
  toolClass === "read" || toolClass === "self" || toolClass === "outwardGated";

/**
 * What one call needs: no card, the card its class always raises (`class`), or a card the tool
 * asked for on this one call (`forced`).
 */
export type ApprovalVerdict = "none" | "class" | "forced";

/**
 * The per-call approval rule, for every binding with a gate. A tool's
 * own `needsApproval` answer wins over its class in either direction, and its `true` is that call's
 * card alone, which no mode or earlier answer lifts. The exception is an *outward* call, which
 * keeps its class's card whatever that answer is, because merging, closing and deleting are not
 * delegated by the charter. The only thing that lifts an outward card is the separate, explicit
 * `delegatedAtFullAutonomy`, and it lifts nothing else: on any other class it is not read.
 */
export const approvalFor = (
  toolClass: AppToolClass,
  needsApproval: boolean | undefined,
  delegatedAtFullAutonomy = false,
): ApprovalVerdict => {
  if (toolClass === "outward") return delegatedAtFullAutonomy ? "none" : "class";
  if (needsApproval === undefined) return allowedWithoutApproval(toolClass) ? "none" : "class";
  return needsApproval ? "forced" : "none";
};

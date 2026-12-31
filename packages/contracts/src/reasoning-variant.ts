import * as Schema from "effect/Schema";

export const ReasoningVariant = Schema.Literals(["none", "low", "medium", "high", "xhigh", "max"]);
export type ReasoningVariant = typeof ReasoningVariant.Type;

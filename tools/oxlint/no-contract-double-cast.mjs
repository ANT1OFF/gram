// Local assertions on parsed fields may be explained at a call site. A double cast on the
// whole message bypasses the contract even when the type-aware rule is disabled there.
const escapeTypes = new Set(["TSUnknownKeyword", "TSAnyKeyword", "TSNeverKeyword"]);

export const noContractDoubleCast = {
  meta: { type: "problem" },
  create(context) {
    const check = (node) => {
      const inner = node.expression;
      if (inner.type !== "TSAsExpression" && inner.type !== "TSTypeAssertion") return;
      if (!escapeTypes.has(inner.typeAnnotation.type)) return;
      context.report({
        node,
        message:
          "A double cast skips the wire contract. Decode the input or construct the typed value from checked fields.",
      });
    };
    return { TSAsExpression: check, TSTypeAssertion: check };
  },
};

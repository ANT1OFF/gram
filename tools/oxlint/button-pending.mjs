// `gram/button-pending`: see the header of `gram.mjs`.

import { relative } from "node:path";
import { ALLOWLISTS } from "./allowlists.mjs";
import { REPO } from "./ast.mjs";

const named = (name, wanted) => name.type === "JSXIdentifier" && name.name === wanted;

const pendingWords = (node) =>
  (node.type === "Literal" || node.type === "StringLiteral") &&
  typeof node.value === "string" &&
  node.value.trimEnd().endsWith("…");

export const buttonPending = {
  meta: {
    type: "problem",
    docs: {
      description: "A Button's pending words go through its `pending` and `pendingLabel` props",
    },
  },
  create(context) {
    const file = relative(REPO, context.filename).replaceAll("\\", "/");
    const { owners, pending } = ALLOWLISTS["button-pending"];
    if (owners.includes(file) || pending.includes(file)) return {};
    return {
      JSXElement(node) {
        if (!named(node.openingElement.name, "Button")) return;
        for (const child of node.children) {
          if (child.type !== "JSXExpressionContainer") continue;
          const swap = child.expression;
          if (swap.type !== "ConditionalExpression" || !pendingWords(swap.consequent)) continue;
          context.report({
            node: child,
            message:
              'A label swapped by hand (`{pending ? "Adding…" : "Add server"}`) flashes on a fast action and changes the button\'s width. Give the Button `pending={…}` and `pendingLabel="Adding…"`, with its own label as children: it disables at once, says the words only once the action is slow, and keeps its width (DESIGN.md, Pending actions).',
          });
        }
      },
    };
  },
};

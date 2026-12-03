// `gram/button-pending`: see the header of `gram.mjs`.

import { relative } from "node:path";
import { ALLOWLISTS } from "./allowlists.mjs";
import { REPO } from "./ast.mjs";

/** Where the kit's Button comes from: the app's own module, or the kit an embedder imports. */
const KIT_BUTTON = /(^|\/)components\/ui\/button$|^@gram\/web\/kit(-lite)?$/;

/** The verb that says an action is under way, opening the words ("Adding…", "Checking out…"). */
const pendingVerb = (node) =>
  (node.type === "Literal" || node.type === "StringLiteral") && typeof node.value === "string"
    ? /^([A-Z][a-z-]*ing)\b.*…\s*$/.exec(node.value)?.[1]?.toLowerCase()
    : undefined;

/**
 * A condition that names an action under way: a state in -ing (`checking`, `retrying`,
 * `isFetchingNextPage`, `step === "opening"`), `pending`, `busy` or `loading…`. So
 * `{advanced ? "Billing options…" : "Billing"}` is a label, not a pending state.
 */
const PENDING_STATE = /[a-z]ing(?![a-z])|[Pp]ending|[Bb]usy|[Ll]oading/;

const pendingSwap = (sourceCode, swap) =>
  swap.type === "ConditionalExpression" &&
  pendingVerb(swap.consequent) !== undefined &&
  PENDING_STATE.test(sourceCode.getText(swap.test));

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
    if (owners.includes(file) || file in pending) return {};
    const buttons = new Set();
    return {
      ImportDeclaration(node) {
        if (!KIT_BUTTON.test(node.source.value)) return;
        for (const specifier of node.specifiers) {
          if (specifier.type !== "ImportSpecifier") continue;
          const imported = specifier.imported.name ?? specifier.imported.value;
          if (imported === "Button") buttons.add(specifier.local.name);
        }
      },
      JSXElement(node) {
        const name = node.openingElement.name;
        if (name.type !== "JSXIdentifier" || !buttons.has(name.name)) return;
        for (const child of node.children) {
          if (child.type !== "JSXExpressionContainer") continue;
          if (!pendingSwap(context.sourceCode, child.expression)) continue;
          context.report({
            node: child,
            message:
              'A label swapped by hand while an action runs (`{pending ? "Adding…" : "Add server"}`) flashes on a fast action and changes the button\'s width. Give the Button `pending={…}` and `pendingLabel="Adding…"`, with its own label as children: it disables at once, says the words only once the action is slow, and keeps its width (DESIGN.md, Pending actions).',
          });
        }
      },
    };
  },
};

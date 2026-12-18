// Prefer narrow store and ledger subscriptions in `apps/web/src/**`: subscribing to the whole
// `byId` map (`useThreadsStore((s) => s.byId)`, `useThreadsStore()`, `Object.values(s.byId)`) or a
// whole workspace ledger (`useOrchestratorLedger`, `useOrchestratorLedgers`) re-renders list rows
// and panels on every background stream tick across unrelated workers. The files not migrated yet
// are in `allowlists.mjs`, with how many each may keep; the list only shrinks.

import { relative } from "node:path";
import { ALLOWLISTS } from "./allowlists.mjs";
import { importOf, isFunction, isTestFile, propertyName, REPO, soleExpression } from "./ast.mjs";

const THREADS_MODULE = /(^|\/)threads(?:\.[cm]?[jt]sx?)?$/;
const ORCHESTRATION_MODULE = /(^|\/)use-orchestration(?:\.[cm]?[jt]sx?)?$/;
const WHOLE_LEDGER_HOOKS = new Set(["useOrchestratorLedger", "useOrchestratorLedgers"]);

const unwrapSelector = (node) => {
  if (node?.type !== "CallExpression" || node.arguments.length !== 1) return node;
  const name =
    node.callee.type === "Identifier"
      ? node.callee.name
      : node.callee.type === "MemberExpression"
        ? propertyName(node.callee)
        : undefined;
  return name === "useShallow" || name === "useSame" ? node.arguments[0] : node;
};

const isParamById = (node, param) =>
  node?.type === "MemberExpression" &&
  node.object.type === "Identifier" &&
  node.object.name === param &&
  propertyName(node) === "byId";

const isObjectValuesById = (node, param) =>
  node?.type === "CallExpression" &&
  node.callee.type === "MemberExpression" &&
  node.callee.object.type === "Identifier" &&
  node.callee.object.name === "Object" &&
  propertyName(node.callee) === "values" &&
  node.arguments.length === 1 &&
  isParamById(node.arguments[0], param);

const coarseThreadsMessage = (node) => {
  if (node.arguments.length === 0) {
    return "`useThreadsStore()` without a selector subscribes to every thread and volatile update. Use a field-level hook from `@/stores/thread-selectors` (e.g. `useThreadTitle`, `useThreadStatus`, `useThreadGit`) or pass a narrow selector.";
  }
  const selector = unwrapSelector(node.arguments[0]);
  if (!isFunction(selector) || selector.params[0]?.type !== "Identifier") return undefined;
  const param = selector.params[0].name;
  const expr = soleExpression(selector);
  if (isParamById(expr, param) || isObjectValuesById(expr, param)) {
    return "Subscribing to the whole `byId` thread map re-renders on every worker's status, activity and git tick. Use a field-level hook from `@/stores/thread-selectors` (`useThreadTitle`, `useThreadStatus`, `useThreadGit`, `useThreadMeta`, `useHasThreads`), select from `s.meta`, or project only the narrow values this component renders.";
  }
  return undefined;
};

export const narrowSubscriptions = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow bare `useThreadsStore((s) => s.byId)` and whole-ledger subscriptions in favour of field-level slice hooks and `useOrchestratorLedgerSelect`",
    },
  },
  create(context) {
    const file = relative(REPO, context.filename).replaceAll("\\", "/");
    if (isTestFile(file)) return {};
    const list = ALLOWLISTS["narrow-subscriptions"];
    if (list.owners.includes(file)) return {};
    const allowed = list.pending[file] ?? 0;
    const sourceCode = context.sourceCode;
    const found = [];

    return {
      CallExpression(node) {
        if (node.callee.type !== "Identifier") return;
        const binding = importOf(sourceCode, node.callee);
        if (!binding) return;

        if (binding.name === "useThreadsStore" && THREADS_MODULE.test(binding.module)) {
          const message = coarseThreadsMessage(node);
          if (message !== undefined) found.push({ node, message });
          return;
        }

        if (WHOLE_LEDGER_HOOKS.has(binding.name) && ORCHESTRATION_MODULE.test(binding.module)) {
          const replacement =
            binding.name === "useOrchestratorLedger"
              ? "useOrchestratorLedgerSelect"
              : "useOrchestratorLedgersSelect";
          found.push({
            node,
            message: `\`${binding.name}\` subscribes to the full workspace ledger, re-rendering when unrelated workers change. Use \`${replacement}\` to project only the slice this component reads.`,
          });
        }
      },
      "Program:exit"() {
        if (found.length <= allowed) return;
        const note =
          allowed > 0
            ? ` (${file} may keep ${allowed} in tools/oxlint/allowlists.mjs, which only shrinks; it has ${found.length}.)`
            : "";
        for (const { node, message } of found) context.report({ node, message: message + note });
      },
    };
  },
};

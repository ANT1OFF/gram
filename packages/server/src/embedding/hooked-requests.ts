import { createHash } from "node:crypto";
import { isForcePush, outwardActions, type OpenSessionOptions } from "@gram/agents";
import type { ApprovalRequest, RequestId, ThreadId } from "@gram/contracts";
import type { DecisionAction } from "@gram/contracts/server";
import { canonical } from "../runtime/canonical.ts";
import { isElicitation } from "./ask-content.ts";
import type { DecisionQuestion } from "./decision-hook.ts";

/** One thing a request does that the hook is asked about. */
export type RequestAction = Pick<DecisionQuestion, "action" | "detail">;

const SHELL_TOOL = /^(?:bash|shell|exec_command|local_shell|command)$/i;

const APP_TOOLS_SERVER = "gram";

const SAME_COMMAND_WITH_ANY = new Set([
  "command",
  "description",
  "parsed",
  "run_in_background",
  "timeout",
]);

const settingsOf = (input: ApprovalRequest["input"]): { readonly settings?: string } => {
  const settings = Object.entries(input).filter(
    ([name, value]) => value !== undefined && value !== false && !SAME_COMMAND_WITH_ANY.has(name),
  );
  if (settings.length === 0) return {};
  const exact = JSON.stringify(canonical(Object.fromEntries(settings)));
  return { settings: createHash("sha256").update(exact).digest("hex") };
};

/**
 * What the hook is asked about `request`: each outward thing its command line does, or the
 * connector call it is. Empty for anything else, which stays an ordinary card. A push that
 * rewrites or deletes what the remote holds carries `force: true`, so a force-push rule applies.
 * Only the command line is read (`isForcePush`): a push that a remote's `push` refspec or `mirror`,
 * set beforehand, makes a rewrite goes as an ordinary push. The remote's own check of the update is
 * what holds that; Gram's Push button always names its destination, so config can't force it.
 * `settings` is a digest of how else the command runs (its folder, its environment, outside the
 * sandbox), and `asks` one of what a connector's own prompt says, so an answer for one is none for
 * another.
 */
export const requestActions = (
  request: Pick<ApprovalRequest, "toolName" | "input" | "description">,
): ReadonlyArray<RequestAction> => {
  if (request.toolName.startsWith("mcp__")) {
    const rest = request.toolName.slice("mcp__".length);
    const at = rest.indexOf("__");
    if (at <= 0) return [];
    const [server, tool] = [rest.slice(0, at), rest.slice(at + 2)];
    if (server === APP_TOOLS_SERVER && !tool.includes("__")) return [];
    const asks =
      isElicitation(request) && request.description !== undefined
        ? { asks: createHash("sha256").update(request.description).digest("hex") }
        : {};
    return [
      {
        action: "connector.call",
        detail: { server, tool, input: request.input, toolName: request.toolName, ...asks },
      },
    ];
  }
  const command = request.input["command"];
  if (!SHELL_TOOL.test(request.toolName) || typeof command !== "string") return [];
  const actions: ReadonlyArray<DecisionAction> = outwardActions(command) ?? ["outward"];
  const force = actions.includes("push") && isForcePush(command);
  const run = { command, ...settingsOf(request.input) };
  return actions.map((action) => ({
    action,
    detail: action === "push" && force ? { ...run, force: true } : run,
  }));
};

/** What a session opens with while the hook is on, over what its thread's policy gave it. */
export const hookedSessionOptions: Pick<OpenSessionOptions, "outwardGate" | "gateConnectors"> = {
  outwardGate: "all",
  gateConnectors: true,
};

/** A card the hook sent to a person, kept so its approval is put to the hook again. */
export interface AskedRequest {
  readonly threadId: ThreadId;
  /** Its card's `helper`: a helper agent's request outlives the thread's turn. */
  readonly helper?: true;
  /** The actions an approval is put to the hook about again, each with its first call's id. */
  readonly actions: ReadonlyArray<RequestAction & { readonly decisionId: string }>;
}

/**
 * A request as the hook's bookkeeping knows it: its thread and its id together, since an agent's
 * request ids are its process's own, and two threads' agents can use the same one.
 */
export type HookedKey = string & { readonly HookedKey: unique symbol };

export const hookedKey = (threadId: ThreadId, requestId: RequestId): HookedKey =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- this is the one place a HookedKey is made
  `${threadId}\u0000${requestId}` as HookedKey;

/** A request put to the hook, as it was asked: its answer is for this request alone. */
export interface DecidingRequest {
  readonly threadId: ThreadId;
  readonly request: ApprovalRequest;
}

/** The requests the hook is deciding, and the ones it sent to a person, across all threads. */
export interface HookedRequests {
  /** Requests put to the hook and not yet answered or made a card. */
  readonly deciding: Map<HookedKey, DecidingRequest>;
  readonly asked: Map<HookedKey, AskedRequest>;
  /**
   * A thread's requests were withdrawn (its turn stopped, its session went): forget them.
   * `keepHelpers` when only its own turn ended, which its helper agents' requests outlive.
   */
  readonly forget: (threadId: ThreadId, keepHelpers?: boolean) => void;
}

export const makeHookedRequests = (): HookedRequests => {
  const deciding = new Map<HookedKey, DecidingRequest>();
  const asked = new Map<HookedKey, AskedRequest>();
  return {
    deciding,
    asked,
    forget: (threadId, keepHelpers = false) => {
      const goes = (of: { readonly threadId: ThreadId }, helper: true | undefined) =>
        of.threadId === threadId && !(keepHelpers && helper === true);
      for (const [id, of] of deciding) if (goes(of, of.request.helper)) deciding.delete(id);
      for (const [id, request] of asked) if (goes(request, request.helper)) asked.delete(id);
    },
  };
};

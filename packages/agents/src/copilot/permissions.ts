import type {
  ApprovalAnswer,
  ApprovalRequest,
  ApprovalScope,
  PermissionMode,
  RequestId,
} from "@gram/contracts";
import type { PermissionRequest, PermissionRequestResult } from "@microsoft/copilot-sdk";
import { isAbsolute, relative, resolve } from "node:path";

import type { OutwardGate } from "../host.ts";
import { gateAsks, outwardKind } from "../outward.ts";

/** What a permission request shows on Gram's card. */
export interface CopilotCard {
  readonly toolName: string;
  readonly input: Record<string, unknown>;
  readonly description?: string;
  readonly scopes: ReadonlyArray<ApprovalScope>;
}

const ONCE: ReadonlyArray<ApprovalScope> = ["once"];
const ONCE_OR_SESSION: ReadonlyArray<ApprovalScope> = ["once", "session"];

const intention = (text: string | undefined) =>
  text === undefined || text.trim() === "" ? {} : { description: text };

/**
 * The card for one of the runtime's requests. A session-wide yes is offered only where the runtime
 * says it can remember one, and never for an outward command, which is asked about every time.
 * "Always" is never offered: the runtime keeps a permanent yes itself (a URL's domain, or a command
 * for a git root), past Gram's cards and its outward gate.
 */
export const cardOf = (request: PermissionRequest): CopilotCard => {
  switch (request.kind) {
    case "shell":
      return {
        toolName: "shell",
        input: { command: request.fullCommandText },
        ...intention(request.intention),
        scopes:
          request.canOfferSessionApproval && outwardKind(request.fullCommandText) === undefined
            ? ONCE_OR_SESSION
            : ONCE,
      };
    case "write":
      return {
        toolName: "write",
        input: { file_path: request.fileName, diff: request.diff },
        ...intention(request.intention),
        scopes: request.canOfferSessionApproval ? ONCE_OR_SESSION : ONCE,
      };
    case "read":
      return {
        toolName: "read",
        input: { path: request.path },
        ...intention(request.intention),
        scopes: ONCE_OR_SESSION,
      };
    case "mcp":
      return {
        toolName: `mcp__${request.serverName}__${request.toolName}`,
        input: { arguments: request.args ?? null },
        description: request.toolTitle,
        scopes: ONCE_OR_SESSION,
      };
    case "url":
      return {
        toolName: "fetch",
        input: { url: request.url },
        ...intention(request.intention),
        scopes: ONCE_OR_SESSION,
      };
    default:
      return { toolName: request.kind, input: {}, scopes: ONCE };
  }
};

/** The approval card Gram shows for `request`, under `id`. */
export const approvalOf = (id: RequestId, request: PermissionRequest): ApprovalRequest => {
  const card = cardOf(request);
  const toolUseId = "toolCallId" in request ? request.toolCallId : undefined;
  return {
    kind: "approval",
    id,
    ...(toolUseId === undefined ? {} : { toolUseId }),
    toolName: card.toolName,
    displayName: card.toolName,
    input: card.input,
    ...(card.description === undefined ? {} : { description: card.description }),
    suggestions: [],
    scopes: card.scopes,
  };
};

/**
 * The runtime's decision for a person's answer, or `undefined` when the answer takes a scope the
 * card didn't offer. A session-wide yes names what it covers, as the runtime needs: the commands,
 * the server's tool, or the URL's domain.
 */
export const decisionOf = (
  request: PermissionRequest,
  answer: ApprovalAnswer,
): PermissionRequestResult | undefined => {
  if (answer.decision === "deny")
    return answer.message === undefined
      ? { kind: "reject" }
      : { kind: "reject", feedback: answer.message };
  if (!cardOf(request).scopes.includes(answer.scope)) return undefined;
  if (answer.scope === "once") return { kind: "approve-once" };
  switch (request.kind) {
    case "shell":
      return {
        kind: "approve-for-session",
        approval: {
          kind: "commands",
          commandIdentifiers: request.commands.map((command) => command.identifier),
        },
      };
    case "write":
      return { kind: "approve-for-session", approval: { kind: "write" } };
    case "read":
      return { kind: "approve-for-session", approval: { kind: "read" } };
    case "mcp":
      return {
        kind: "approve-for-session",
        approval: { kind: "mcp", serverName: request.serverName, toolName: request.toolName },
      };
    case "url":
      return { kind: "approve-for-session", domain: new URL(request.url).hostname };
    default:
      return undefined;
  }
};

const inside = (path: string, roots: ReadonlyArray<string>) =>
  roots.some((root) => {
    const from = relative(resolve(root), resolve(path));
    return from === "" || (!from.startsWith("..") && !isAbsolute(from));
  });

/**
 * What Gram answers without asking, for the thread's mode, or `undefined` to ask the person. The
 * outward gate comes first: a gated command is asked about in every mode. Bypass approves the rest
 * once; reads inside the thread's folders, and in Accept edits its writes there too, go through.
 */
export const autoAnswer = (
  request: PermissionRequest,
  mode: PermissionMode,
  gate: OutwardGate | undefined,
  roots: ReadonlyArray<string>,
): PermissionRequestResult | undefined => {
  if (request.kind === "shell" && gateAsks(gate, outwardKind(request.fullCommandText)))
    return undefined;
  if (mode === "bypassPermissions") return { kind: "approve-once" };
  if (request.kind === "read" && inside(request.path, roots)) return { kind: "approve-once" };
  if (mode === "acceptEdits" && request.kind === "write" && inside(request.fileName, roots))
    return { kind: "approve-once" };
  return undefined;
};

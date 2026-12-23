import type {
  ApprovalAnswer,
  ApprovalRequest,
  ApprovalScope,
  PermissionMode,
  RequestId,
} from "@gram/contracts";
import type { PermissionRequest, PermissionRequestResult } from "@microsoft/copilot-sdk";
import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

import { landing } from "../acp/permissions.ts";
import type { OutwardGate } from "../host.ts";
import { gateAsks, outwardKind } from "../outward.ts";

/** What a permission request shows on Gram's card. */
export interface CopilotCard {
  readonly toolName: string;
  readonly input: Record<string, unknown>;
  readonly description?: string;
  /** What the runtime adds of its own, apart from the agent's words (`ApprovalRequest.warnings`). */
  readonly warnings?: ReadonlyArray<string>;
  readonly scopes: ReadonlyArray<ApprovalScope>;
}

const ONCE: ReadonlyArray<ApprovalScope> = ["once"];
const ONCE_OR_SESSION: ReadonlyArray<ApprovalScope> = ["once", "session"];

const intention = (text: string | undefined) =>
  text === undefined || text.trim() === "" ? {} : { description: text };

const MANAGED = "Your organisation's Copilot policy asks a person to approve this.";

const filled = (lines: ReadonlyArray<string | undefined>) =>
  lines.filter((line): line is string => line !== undefined && line.trim() !== "");

const warned = (lines: ReadonlyArray<string | undefined>) => {
  const warnings = filled(lines);
  return warnings.length === 0 ? {} : { warnings };
};

const shellWords = (request: Extract<PermissionRequest, { kind: "shell" }>) => {
  const bypass =
    request.requestSandboxBypass === true
      ? request.requestSandboxPermissive === true
        ? "Runs again in the sandbox with its file limits only recorded."
        : "Runs outside the sandbox."
      : undefined;
  const why = bypass === undefined ? undefined : request.requestSandboxBypassReason;
  return {
    ...intention(filled([request.intention, why]).join("\n")),
    ...warned([bypass, request.warning]),
  };
};

/**
 * The card for one of the runtime's requests. A session-wide yes is offered only where the runtime
 * says it can remember one, and never for an outward command or a request an organisation's policy
 * keeps for a person, which are asked about every time. The card says what the runtime adds: a
 * shell command's warning, that it would leave the sandbox, and such a policy.
 * "Always" is never offered: the runtime keeps a permanent yes itself (a URL's domain, or a command
 * for a git root), past Gram's cards and its outward gate.
 */
export const cardOf = (request: PermissionRequest): CopilotCard => {
  const card = baseCard(request);
  if (request.managedApprovalRequired !== true) return card;
  return {
    ...card,
    ...warned([MANAGED, ...(card.warnings ?? [])]),
    scopes: ONCE,
  };
};

const baseCard = (request: PermissionRequest): CopilotCard => {
  switch (request.kind) {
    case "shell":
      return {
        toolName: "shell",
        input: { command: request.fullCommandText },
        ...shellWords(request),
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
        scopes: ONCE,
      };
    case "read":
      return {
        toolName: "read",
        input: { path: request.path },
        ...intention(request.intention),
        scopes: ONCE,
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
    default: {
      const { kind, ...rest } = request;
      return { toolName: kind, input: rest, scopes: ONCE };
    }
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
    ...(card.warnings === undefined ? {} : { warnings: card.warnings }),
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

const realRoot = (root: string) => {
  try {
    return realpathSync(resolve(root));
  } catch {
    return undefined;
  }
};

/**
 * Whether `path` lands, once every link on the way is followed, inside one of `roots` (also
 * followed). A path with a `..` step, one that is itself a link, or one either side of which can't
 * be resolved, isn't: Gram asks.
 */
export const landsInside = (path: string, roots: ReadonlyArray<string>): boolean => {
  if (path === "" || path.split(/[\\/]/).includes("..")) return false;
  const [first] = roots;
  if (first === undefined) return false;
  const real = landing(resolve(first, path));
  if (real === undefined) return false;
  return roots.some((root) => {
    const base = realRoot(root);
    if (base === undefined) return false;
    const from = relative(base, real);
    return from === "" || (!from.split(/[\\/]/).includes("..") && !isAbsolute(from));
  });
};

const writtenPaths = (request: Extract<PermissionRequest, { kind: "write" }>) =>
  [
    request.fileName,
    ...(
      (
        request as {
          fileEdits?: ReadonlyArray<{ before?: { path?: string }; after?: { path?: string } }>;
        }
      ).fileEdits ?? []
    ).flatMap((each) => [each.before?.path, each.after?.path]),
  ].filter((path): path is string => typeof path === "string");

/**
 * What Gram answers without asking, for the thread's mode, or `undefined` to ask the person. A
 * request an organisation's policy keeps for a person (`managedApprovalRequired`), and a command
 * the outward gate holds, are asked about in every mode. Bypass approves the rest once; reads
 * inside the thread's folders, and in Accept edits its writes there too, go through.
 */
export const autoAnswer = (
  request: PermissionRequest,
  mode: PermissionMode,
  gate: OutwardGate | undefined,
  roots: ReadonlyArray<string>,
): PermissionRequestResult | undefined => {
  if (request.managedApprovalRequired === true) return undefined;
  if (request.kind === "shell" && gateAsks(gate, outwardKind(request.fullCommandText)))
    return undefined;
  if (mode === "bypassPermissions") return { kind: "approve-once" };
  if (request.kind === "read" && landsInside(request.path, roots)) return { kind: "approve-once" };
  if (
    mode === "acceptEdits" &&
    request.kind === "write" &&
    writtenPaths(request).every((path) => landsInside(path, roots))
  )
    return { kind: "approve-once" };
  return undefined;
};

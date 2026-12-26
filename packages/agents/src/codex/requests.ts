import { resolve } from "node:path";

import {
  RequestId,
  revealHidden,
  type ApprovalScope,
  type PendingRequest,
  type RequestAnswer,
} from "@gram/contracts";
import type { OutwardGate } from "../host.ts";
import { gateAsks, gateLevel, outwardKind, type OutwardKind } from "../outward.ts";
import { promptAnswer, promptScopes, promptSubject, type McpPrompt } from "../mcp-elicitation.ts";
import { extraPermissions } from "./extra-permissions.ts";
import type { ServerRequest } from "./protocol/ServerRequest.ts";
import type { CommandExecutionApprovalDecision } from "./protocol/v2/CommandExecutionApprovalDecision.ts";
import type { FileUpdateChange } from "./protocol/v2/FileUpdateChange.ts";

type Elicitation = Extract<ServerRequest, { method: "mcpServer/elicitation/request" }>["params"];

const promptOf = (p: Elicitation): McpPrompt => ({
  serverName: p.serverName,
  message: "message" in p ? p.message : "",
  mode: p.mode,
  ...("requestedSchema" in p ? { requestedSchema: p.requestedSchema } : {}),
  meta: p["_meta"],
});

/**
 * The card id for a Codex server request. Codex numbers its requests from zero in each app-server
 * process, so a session's `scope` (its own, minted when it opens) keeps two sessions' cards, or one
 * thread's across a restart, from sharing an id.
 */
export const codexRequestId = (jsonRpcId: string | number, scope: string): RequestId =>
  RequestId.make(`codex-${scope}-${jsonRpcId}`);

const commandScopes = (
  available: ReadonlyArray<unknown> | null | undefined,
): Array<ApprovalScope> => {
  if (available === null || available === undefined) return ["once", "session"];
  const scopes: Array<ApprovalScope> = ["once"];
  if (available.includes("acceptForSession")) scopes.push("session");
  if (
    available.some(
      (d) => typeof d === "object" && d !== null && "acceptWithExecpolicyAmendment" in d,
    )
  ) {
    scopes.push("always");
  }
  return scopes;
};

type CommandApproval = Extract<
  ServerRequest,
  { method: "item/commandExecution/requestApproval" }
>["params"];

const kindOf = (p: CommandApproval): OutwardKind | undefined => {
  const kinds = [p.command, ...(p.commandActions ?? []).map((action) => action.command)].map(
    (command) => (typeof command === "string" ? outwardKind(command) : undefined),
  );
  return kinds.includes("irreversible") ? "irreversible" : kinds.find((kind) => kind !== undefined);
};

const exactCommand = (p: CommandApproval): string =>
  typeof p.command === "string" && p.command.trim() !== "" ? p.command : "";

type PermissionsApproval = Extract<
  ServerRequest,
  { method: "item/permissions/requestApproval" }
>["params"];

const profileOf = (p: CommandApproval | PermissionsApproval) =>
  "permissions" in p ? p.permissions : p.additionalPermissions;

const PERMISSION_WORDS_SHOWN_EVERYWHERE_MAX_CHARS = 500;

const withheldAllow = (p: CommandApproval | PermissionsApproval): string | undefined => {
  if (
    !("permissions" in p) &&
    exactCommand(p) === "" &&
    (p.networkApprovalContext ?? null) === null
  )
    return "Codex didn't send the exact command it would run, so this can't be allowed from here.";
  const extra = extraPermissions(profileOf(p));
  if (extra === undefined)
    return "Codex asks for a permission that Gram can't name, so this can't be allowed from here.";
  return revealHidden(extra.join(" ")).length > PERMISSION_WORDS_SHOWN_EVERYWHERE_MAX_CHARS
    ? "Codex asks for more permissions at once than fit here, so this can't be allowed from here."
    : undefined;
};

const warningsOf = (
  p: CommandApproval | PermissionsApproval,
  threadCwd: string | undefined,
): { warnings?: string[] } => {
  const warnings = [
    ...(extraPermissions(profileOf(p)) ?? []),
    ...(p.cwd && threadCwd !== undefined && resolve(p.cwd) !== resolve(threadCwd)
      ? [`Runs in ${p.cwd}, not in the thread's own folder.`]
      : []),
  ];
  return warnings.length === 0 ? {} : { warnings };
};

/**
 * What a session under the outward gate does with a server request before anyone sees it:
 * - `askOnce`: a command the gate's level asks about. Always a card, and only ever for this one run.
 * - `accept`: answered by the adapter, with no card.
 * - `pass`: the ordinary card.
 */
export type GateVerdict = "askOnce" | "accept" | "pass";

/**
 * The gate's verdict on `request`, for a gate at `level` (every outward command, unless told
 * otherwise). `answersItself` is true in the one mode where Codex is told to ask about every
 * command (`untrusted`) only so the adapter can see them: there, a command the level doesn't ask
 * about (at `irreversible`, a push and a new PR among them) and a file change are accepted unseen,
 * as bypass promises. A request the adapter can't read as one plain command (input to a running
 * terminal, a network or permission grant, no command text) stays a card.
 */
export const gateVerdict = (
  request: ServerRequest,
  answersItself: boolean,
  level: OutwardGate = "all",
): GateVerdict => {
  if (request.method === "item/commandExecution/requestApproval") {
    const p = request.params;
    if (gateAsks(level, kindOf(p))) return "askOnce";
    const plain =
      p.kind === "command" &&
      typeof p.command === "string" &&
      p.command.trim() !== "" &&
      (p.networkApprovalContext ?? null) === null &&
      (p.additionalPermissions ?? null) === null;
    return answersItself && plain ? "accept" : "pass";
  }
  if (request.method === "item/fileChange/requestApproval") {
    return answersItself && (request.params.grantRoot ?? null) === null ? "accept" : "pass";
  }
  return "pass";
};

/** The result that lets a request the gate accepted run: `accept`, once. */
export const GATE_ACCEPT = { decision: "accept" } as const;

const withholdsAlways = (level: OutwardGate | undefined, kind: OutwardKind | undefined): boolean =>
  level !== undefined && kind !== undefined;

/**
 * The card for a server request, or `undefined` for requests the adapter declines on its own.
 * `changes` are the file change item's patches, which the approval request doesn't repeat.
 * `gate` is the session's outward gate (`true` being the older spelling of `all`): a command the
 * gate asks about gets a card that offers "once" alone, and any other outward command one without
 * "always" (`withholdsAlways`). A command that runs elsewhere than in `threadCwd` says where.
 */
export const toPendingRequest = (
  request: ServerRequest,
  idScope: string,
  changes: (itemId: string) => ReadonlyArray<FileUpdateChange> | undefined,
  gate: boolean | OutwardGate = false,
  promptsOnce = false,
  threadCwd?: string,
): PendingRequest | undefined => {
  const level = gateLevel(gate);
  const id = codexRequestId(request.id, idScope);
  switch (request.method) {
    case "item/commandExecution/requestApproval": {
      const p = request.params;
      const kind = kindOf(p);
      const command = exactCommand(p);
      const parsed = (p.commandActions ?? []).map((action) => action.command).join("; ");
      const network = p.networkApprovalContext ?? null;
      const withheld = withheldAllow(p);
      return {
        kind: "approval",
        id,
        toolUseId: p.itemId,
        toolName: "Bash",
        displayName: "Bash",
        input: {
          ...(command === "" ? {} : { command }),
          ...(parsed === "" || parsed === command ? {} : { parsed }),
          ...(network === null ? {} : { network: `${network.protocol}://${network.host}` }),
          ...(p.cwd ? { cwd: p.cwd } : {}),
        },
        ...(withheld === undefined ? {} : { allowWithheld: withheld }),
        ...(p.reason ? { description: p.reason } : {}),
        ...warningsOf(p, threadCwd),
        suggestions: [],
        scopes: gateAsks(level, kind)
          ? ["once"]
          : commandScopes(
              (p as { availableDecisions?: ReadonlyArray<unknown> | null }).availableDecisions,
            ).filter((scope) => scope !== "always" || !withholdsAlways(level, kind)),
      };
    }
    case "item/fileChange/requestApproval": {
      const p = request.params;
      const patches = changes(p.itemId) ?? [];
      return {
        kind: "approval",
        id,
        toolUseId: p.itemId,
        toolName: "Edit",
        displayName: "Edit",
        input: { ...(patches[0] ? { file_path: patches[0].path } : {}), changes: patches },
        ...(p.reason ? { description: p.reason } : {}),
        ...(p.grantRoot ? { blockedPath: p.grantRoot } : {}),
        suggestions: [],
        scopes: ["once", "session"],
      };
    }
    case "item/permissions/requestApproval": {
      const p = request.params;
      const withheld = withheldAllow(p);
      return {
        kind: "approval",
        id,
        toolUseId: p.itemId,
        toolName: "permissions",
        displayName: "Permissions",
        input: { permissions: p.permissions, cwd: p.cwd },
        ...(withheld === undefined ? {} : { allowWithheld: withheld }),
        ...warningsOf(p, undefined),
        ...(p.reason ? { description: p.reason } : {}),
        suggestions: [],
        scopes: ["once", "session"],
      };
    }
    case "item/tool/requestUserInput": {
      const p = request.params;
      return {
        kind: "question",
        id,
        toolUseId: p.itemId,
        questions: p.questions.map((q) => ({
          question: q.question,
          header: q.header,
          multiSelect: false,
          options: (q.options ?? []).map((o) => ({ label: o.label, description: o.description })),
        })),
      };
    }
    case "mcpServer/elicitation/request": {
      const p = request.params;
      const prompt = promptOf(p);
      const scopes = promptScopes(prompt, level !== undefined || promptsOnce);
      if (scopes.length === 0) return undefined;
      const subject = promptSubject(prompt);
      const message = prompt.message.trim();
      return {
        kind: "approval",
        id,
        toolName: `mcp__${p.serverName}__elicitation`,
        displayName: subject ?? p.serverName,
        input: { server: p.serverName, ...(subject === undefined ? {} : { app: subject }) },
        ...(message === "" ? {} : { description: message }),
        suggestions: [],
        scopes,
      };
    }
    default:
      return undefined;
  }
};

/**
 * The JSON-RPC result answering `request` with the user's `answer`. `gate` is the session's outward
 * gate, as for `toPendingRequest`: what it asks about is accepted for the one run whatever scope
 * the answer names, and no outward command's answer writes a rule. In a gated session a denied
 * command is always `decline`d: under `untrusted` Codex offers only accept and `cancel`, and
 * `cancel` interrupts the whole turn, where `decline` (which it takes all the same) hands the
 * command back to the model as "rejected by user" and lets the work go on without the push. So it
 * is in an ungated session that asks before everything (`asksEverything`).
 */
export const responseFor = (
  request: ServerRequest,
  answer: RequestAnswer,
  gate: boolean | OutwardGate = false,
  promptsOnce = false,
  asksEverything = false,
): unknown => {
  const level = gateLevel(gate);
  const gated = level !== undefined;
  const allow = answer.kind === "approval" && answer.decision === "allow";
  const scope = answer.kind === "approval" ? answer.scope : "once";
  switch (request.method) {
    case "item/commandExecution/requestApproval": {
      const p = request.params;
      const kind = kindOf(p);
      const available = (p as { availableDecisions?: ReadonlyArray<unknown> | null })
        .availableDecisions;
      const offers = (decision: string) =>
        available === null || available === undefined || available.includes(decision);
      let decision: CommandExecutionApprovalDecision;
      if (!allow || withheldAllow(p) !== undefined)
        decision = gated || asksEverything || offers("decline") ? "decline" : "cancel";
      else if (gateAsks(level, kind)) decision = "accept";
      else if (
        scope === "always" &&
        p.proposedExecpolicyAmendment &&
        !withholdsAlways(level, kind)
      ) {
        decision = {
          acceptWithExecpolicyAmendment: { execpolicy_amendment: p.proposedExecpolicyAmendment },
        };
      } else
        decision = scope !== "once" && offers("acceptForSession") ? "acceptForSession" : "accept";
      return { decision };
    }
    case "item/fileChange/requestApproval":
      return { decision: !allow ? "decline" : scope === "once" ? "accept" : "acceptForSession" };
    case "item/permissions/requestApproval": {
      const p = request.params;
      return allow && withheldAllow(p) === undefined
        ? {
            permissions: {
              ...(p.permissions.network ? { network: p.permissions.network } : {}),
              ...(p.permissions.fileSystem ? { fileSystem: p.permissions.fileSystem } : {}),
            },
            scope: scope === "once" ? "turn" : "session",
          }
        : { permissions: {}, scope: "turn" };
    }
    case "item/tool/requestUserInput": {
      const p = request.params;
      const given = answer.kind === "question" ? answer.answers : {};
      return {
        answers: Object.fromEntries(
          p.questions.map((q) => [q.id, { answers: [...(given[q.question] ?? [])] }]),
        ),
      };
    }
    case "mcpServer/elicitation/request": {
      const { action, content, persist } = promptAnswer(
        promptOf(request.params),
        allow,
        scope,
        gated || promptsOnce,
      );
      return {
        action,
        content: content ?? null,
        _meta: persist === undefined ? null : { persist },
      };
    }
    default:
      return { decision: "cancel" };
  }
};

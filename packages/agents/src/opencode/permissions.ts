import {
  AnswerUndelivered,
  type AgentEvent,
  type ApprovalScope,
  type PermissionMode,
  type RequestAnswer,
  type RequestId,
} from "@gram/contracts";
import type { outwardLogFor } from "../outward-log.ts";
import type { OpenCodeClient, OpenCodeSessionInfo } from "./client.ts";
import {
  asksPerson,
  connectorTool,
  grantsOf,
  savedPastGate,
  seesEveryAct,
  verdictOn,
  type OpenCodeConnectorTool,
  type OpenCodeGate,
} from "./gate.ts";
import type { OpenCodeMapper } from "./mapper.ts";
import {
  field,
  formOf,
  permissionOf,
  type OpenCodeEvent,
  type OpenCodeForm,
  type OpenCodePermission,
  type OpenCodePermissionReply,
} from "./protocol.ts";
import { formAnswerOf, questionOf } from "./questions.ts";

const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const DECLINED = "The user declined this. Go on without it, or ask what they want instead.";

const FORM_UNSHOWN = "OpenCode asked for something Gram can't show, so it was declined.";

const STRICTEST: OpenCodeGate = { outward: "all", connectors: true, logs: true };

export interface OpenCodePermissionsOptions {
  readonly client: OpenCodeClient;
  readonly sessionId: string;
  readonly directory: string;
  readonly gate: OpenCodeGate;
  /** Gram's app tools are served to the session. */
  readonly appTools: boolean;
  readonly mode: PermissionMode;
  readonly machineHolds: boolean;
  readonly log: ReturnType<typeof outwardLogFor>;
  readonly emit: (event: AgentEvent) => void;
  readonly mapper: () => OpenCodeMapper;
}

/**
 * The requests of one session and its subagents: which the adapter answers itself, which become
 * cards, and what the user's answers let through (`verdictOn`).
 */
export const makeOpenCodePermissions = (options: OpenCodePermissionsOptions) => {
  const { client, sessionId, gate, emit, log } = options;
  let mode = options.mode;
  let changing = false;
  let servers: ReadonlyArray<string> = [];
  let logged = seesEveryAct(gate);
  const granted = new Set<string>();
  const under = new Map<string, string>();
  const permissions = new Map<string, OpenCodePermission>();
  const forms = new Map<string, OpenCodeForm>();

  const unseen = (): void => {
    if (!logged) return;
    logged = false;
    log.opened(false);
  };

  const savedPast = async (session: OpenCodeSessionInfo) => {
    if (session.projectID === undefined)
      throw new Error("this OpenCode doesn't say which project a session is in. Update OpenCode.");
    return (await client.savedPermissions(session.projectID)).flatMap((saved) => {
      const whose = savedPastGate(saved, gate, servers, options.appTools);
      return whose === undefined ? [] : [{ saved, whose }];
    });
  };

  const isGranted = (permission: OpenCodePermission): boolean => {
    const grants = grantsOf(permission);
    return grants.length > 0 && grants.every((grant) => granted.has(grant));
  };

  const connector = (name: string): OpenCodeConnectorTool | undefined =>
    connectorTool(name, servers, options.appTools);

  const refreshServers = async (): Promise<void> => {
    servers = (await client.mcpServers(options.directory)).map(({ name }) => name);
  };

  const undelivered = (error: unknown) =>
    emit({
      type: "notice",
      level: "error",
      message: `OpenCode didn't take Gram's answer: ${said(error)}`,
    });

  const starting = (permission: OpenCodePermission): void => {
    if (permission.action !== "shell" && connector(permission.action) === undefined) return;
    const { toolName, input } = options.mapper().callOf(permission);
    log.starting(permission.source?.id ?? permission.id, toolName, input);
  };

  const show = (event: OpenCodeEvent, from: string, scopes?: ReadonlyArray<ApprovalScope>) => {
    const card = { helper: from !== sessionId, ...(scopes === undefined ? {} : { scopes }) };
    const data = { ...event.data, sessionID: sessionId };
    for (const out of options.mapper().map({ ...event, data }, card)) emit(out);
  };

  const asked = (event: OpenCodeEvent, from: string): void => {
    const permission = permissionOf(event.data);
    if (permission === undefined) return;
    const verdict = verdictOn({
      permission,
      mode,
      gate,
      connector: connector(permission.action),
      helper: from !== sessionId,
      granted: isGranted(permission),
    });
    if (verdict.kind === "refuse") {
      client.reply(from, permission.id, "reject", verdict.message).catch(undelivered);
      return;
    }
    if (verdict.kind === "allow" && (!changing || connector(permission.action)?.own === true)) {
      starting(permission);
      client.reply(from, permission.id, "once").catch(undelivered);
      return;
    }
    under.set(permission.id, from);
    permissions.set(permission.id, permission);
    show(event, from, verdict.kind === "ask" ? verdict.scopes : ["once"]);
  };

  const formAsked = (event: OpenCodeEvent, from: string): void => {
    const form = formOf(event.data["form"]);
    if (form === undefined) return;
    if (questionOf(form) === undefined) {
      emit({ type: "notice", level: "warning", message: FORM_UNSHOWN });
      client.cancelForm(from, form.id).catch(undelivered);
      return;
    }
    under.set(form.id, from);
    forms.set(form.id, form);
    show(event, from);
  };

  const settle = (event: OpenCodeEvent, id: string | undefined, from: string): void => {
    if (id === undefined || (from !== sessionId && under.get(id) !== from)) return;
    under.delete(id);
    permissions.delete(id);
    forms.delete(id);
    show(event, from);
  };

  const allow = async (
    from: string,
    requestId: string,
    scope: "once" | "session" | "always",
  ): Promise<OpenCodePermissionReply> => {
    const permission = permissions.get(requestId);
    if (permission === undefined) return "once";
    starting(permission);
    if (scope === "once") return "once";
    const verdict = verdictOn({
      permission,
      mode,
      gate,
      connector: connector(permission.action),
      helper: from !== sessionId,
      granted: false,
    });
    if (verdict.kind === "ask" && !verdict.scopes.includes("session")) return "once";
    for (const grant of grantsOf(permission)) granted.add(grant);
    const reachesGated = grantsOf(permission).some(
      (grant) =>
        savedPastGate(
          { action: permission.action, resource: grant.slice(grant.indexOf("\0") + 1) },
          STRICTEST,
          servers,
          options.appTools,
        ) !== undefined,
    );
    return scope === "session" || asksPerson(gate) || reachesGated ? "once" : "always";
  };

  const answer = async (requestId: string, given: RequestAnswer): Promise<void> => {
    const from = under.get(requestId) ?? sessionId;
    const form = forms.get(requestId);
    if (form !== undefined) {
      const answers = given.kind === "question" ? formAnswerOf(form, given) : undefined;
      await (answers === undefined
        ? client.cancelForm(from, requestId)
        : client.answerForm(from, requestId, answers));
      return;
    }
    if (given.kind !== "approval") throw new Error("OpenCode isn't asking that question any more.");
    if (given.decision === "deny") {
      await client.reply(from, requestId, "reject", given.message ?? DECLINED);
      return;
    }
    await client.reply(from, requestId, await allow(from, requestId, given.scope));
  };

  return {
    connector,
    refreshServers,
    /** Handles `event` if it is about a request, as one of the session `from`. */
    saw: (event: OpenCodeEvent, from: string): void => {
      switch (event.type) {
        case "permission.asked":
          return asked(event, from);
        case "permission.replied":
          return settle(event, field.string(event.data, "requestID"), from);
        case "form.created":
          return formAsked(event, from);
        case "form.replied":
        case "form.cancelled":
          return settle(event, field.string(event.data, "id"), from);
        default:
      }
    },
    /** A subagent's session ended: OpenCode drops what it was asking without a word. */
    ended: (from: string): void => {
      for (const [id, session] of under)
        if (session === from)
          settle({ type: "permission.replied", data: { requestID: id } }, id, from);
    },
    respond: (requestId: RequestId, given: RequestAnswer): Promise<void> =>
      answer(requestId, given).catch((error: unknown) => {
        throw new AnswerUndelivered({ message: said(error) });
      }),
    /** Runs `change`, and asks about everything until it has finished. */
    changeMode: async (next: PermissionMode, change: () => Promise<void>): Promise<void> => {
      changing = true;
      try {
        await change();
        mode = next;
      } finally {
        changing = false;
      }
    },
    /**
     * Sees to it that nothing OpenCode has saved for the project answers in the user's place: it
     * saves an "always" for every session there, and asks nothing it covers. What stands on a
     * machine of Gram's own is removed; what the user saved on theirs stays, and the session is
     * refused.
     */
    clearSaved: async (session: OpenCodeSessionInfo): Promise<void> => {
      if (!seesEveryAct(gate)) return;
      const past = await savedPast(session).catch((error: unknown) => {
        if (asksPerson(gate)) throw error;
        unseen();
        return [];
      });
      const kept = past.filter(({ whose }) => whose === "user" && !options.machineHolds);
      await Promise.all(
        past
          .filter((each) => !kept.includes(each))
          .map(({ saved }) => client.forgetPermission(saved.id)),
      );
      if (kept.length === 0) return;
      if (asksPerson(gate)) {
        const names = kept.map(({ saved }) => `${saved.action} ${saved.resource}`).join(", ");
        throw new Error(
          `OpenCode has "always allow" saved in this project for ${names}, so it would run them without asking. Remove that in OpenCode, then try again.`,
        );
      }
      unseen();
    },
    /** The session is to run something no request tells of, so its log no longer sees everything. */
    unseen,
    /** Whether the log sees every command, said once the session is open. */
    logs: (): boolean => logged,
  };
};

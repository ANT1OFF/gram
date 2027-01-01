import {
  parseEvent,
  type OpenCodeEvent,
  type OpenCodeModel,
  type OpenCodeModelRef,
  type OpenCodePermission,
  type OpenCodePermissionReply,
  type OpenCodePermissionRule,
  type OpenCodeCommand,
  type OpenCodeContext,
  type OpenCodeFile,
  type OpenCodeForm,
  type OpenCodeFormAnswer,
  type OpenCodeMcpStatus,
  type OpenCodeMessage,
  type OpenCodeSavedPermission,
  formOf,
  permissionOf,
} from "./protocol.ts";

/** The subset of `fetch` the client needs; injected in tests. */
export type OpenCodeFetch = (
  url: string,
  init: {
    readonly method: string;
    readonly headers: Record<string, string>;
    readonly body?: string;
    readonly signal?: AbortSignal;
  },
) => Promise<Response>;

/** A failed call to the server, with its status; the message never carries the password. */
export class OpenCodeRequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = "OpenCodeRequestError";
  }
}

export interface OpenCodeClientOptions {
  /** `http://127.0.0.1:<port>`, as `opencode serve` printed it. */
  readonly baseUrl: string;
  /** The server's password (`OPENCODE_SERVER_PASSWORD`), sent as Basic auth for `opencode`. */
  readonly password: string;
  readonly fetch?: OpenCodeFetch;
}

export interface OpenCodeSessionInfo {
  readonly id: string;
  readonly title?: string;
  readonly directory?: string;
  readonly updated?: number;
  readonly created?: number;
  /** The session a subagent's session was made from. */
  readonly parentID?: string;
  /** The session this one was forked from: its messages are copies, in order, with ids of their own. */
  readonly forkedFrom?: string;
  readonly projectID?: string;
}

export interface OpenCodePromptOptions {
  readonly delivery?: "steer" | "queue";
  readonly files?: ReadonlyArray<OpenCodeFile>;
}

/** An MCP server of OpenCode's own config: `url` for a remote one. */
export interface OpenCodeConfiguredServer {
  readonly name: string;
  readonly url?: string;
  /** Turned off in the config, though it can be connected all the same. */
  readonly disabled?: true;
}

export interface OpenCodeClient {
  createSession(input: {
    readonly directory: string;
    readonly model?: OpenCodeModelRef;
    readonly agent?: string;
    readonly permissions?: ReadonlyArray<OpenCodePermissionRule>;
  }): Promise<OpenCodeSessionInfo>;
  getSession(sessionId: string): Promise<OpenCodeSessionInfo | undefined>;
  listSessions(directory: string, limit: number): Promise<ReadonlyArray<OpenCodeSessionInfo>>;
  /** The sessions made from this one, such as its subagents'. */
  children(sessionId: string): Promise<ReadonlyArray<OpenCodeSessionInfo>>;
  /** The MCP servers OpenCode's own config gives a session in `directory`, less the disabled. */
  configuredServers(directory: string): Promise<ReadonlyArray<OpenCodeConfiguredServer>>;
  /** Starts a turn, or (`steer`) delivers mid-turn at the next step. */
  prompt(sessionId: string, text: string, options?: OpenCodePromptOptions): Promise<void>;
  /** Runs one of `commands` with what follows its name. */
  command(
    sessionId: string,
    name: string,
    text: string,
    options?: OpenCodePromptOptions,
  ): Promise<void>;
  compact(sessionId: string): Promise<void>;
  commands(directory: string): Promise<ReadonlyArray<OpenCodeCommand>>;
  /** The session's whole history, oldest first. */
  messages(sessionId: string): Promise<ReadonlyArray<OpenCodeMessage>>;
  /** A new session with this one's history, or only what came before one of its messages. */
  fork(sessionId: string, before?: string): Promise<OpenCodeSessionInfo>;
  /** Puts the session in another folder, from its next step on. */
  move(sessionId: string, directory: string): Promise<void>;
  /** Drops this message and everything after it from the session, leaving files as they are. */
  revert(sessionId: string, messageId: string): Promise<void>;
  /** Standing instructions in the session's system context, which outlive a compaction. */
  setInstructions(sessionId: string, text: string): Promise<void>;
  /** Takes `setInstructions`'s away; nothing when there are none. */
  clearInstructions(sessionId: string): Promise<void>;
  deleteSession(sessionId: string): Promise<void>;
  context(sessionId: string): Promise<OpenCodeContext | undefined>;
  savedPermissions(projectId: string): Promise<ReadonlyArray<OpenCodeSavedPermission>>;
  forgetPermission(id: string): Promise<void>;
  forms(sessionId: string): Promise<ReadonlyArray<OpenCodeForm>>;
  answerForm(sessionId: string, formId: string, answer: OpenCodeFormAnswer): Promise<void>;
  cancelForm(sessionId: string, formId: string): Promise<void>;
  /** Every MCP server a session in `directory` has, connected or not. */
  mcpServers(directory: string): Promise<ReadonlyArray<OpenCodeMcpStatus>>;
  connectMcp(directory: string, name: string): Promise<void>;
  disconnectMcp(directory: string, name: string): Promise<void>;
  interrupt(sessionId: string): Promise<void>;
  setPermissions(sessionId: string, rules: ReadonlyArray<OpenCodePermissionRule>): Promise<void>;
  setAgent(sessionId: string, agent: string): Promise<void>;
  setModel(sessionId: string, model: OpenCodeModelRef): Promise<void>;
  permissions(sessionId: string): Promise<ReadonlyArray<OpenCodePermission>>;
  reply(
    sessionId: string,
    requestId: string,
    decision: OpenCodePermissionReply,
    message?: string,
  ): Promise<void>;
  models(directory: string): Promise<ReadonlyArray<OpenCodeModel>>;
  /**
   * Reads `GET /api/event` until `signal` aborts or the server closes it, handing each event to
   * `onEvent`. Resolves when the stream ends; rejects when it can't be opened.
   */
  subscribe(onEvent: (event: OpenCodeEvent) => void, signal: AbortSignal): Promise<void>;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const sessionInfo = (value: unknown): OpenCodeSessionInfo | undefined => {
  if (!isRecord(value) || typeof value["id"] !== "string") return undefined;
  const time = isRecord(value["time"]) ? value["time"] : {};
  const location = isRecord(value["location"]) ? value["location"] : {};
  const fork = isRecord(value["fork"]) ? value["fork"] : {};
  return {
    id: value["id"],
    ...(typeof value["title"] === "string" ? { title: value["title"] } : {}),
    ...(typeof location["directory"] === "string" ? { directory: location["directory"] } : {}),
    ...(typeof time["updated"] === "number" ? { updated: time["updated"] } : {}),
    ...(typeof time["created"] === "number" ? { created: time["created"] } : {}),
    ...(typeof value["parentID"] === "string" ? { parentID: value["parentID"] } : {}),
    ...(typeof fork["sessionID"] === "string" ? { forkedFrom: fork["sessionID"] } : {}),
    ...(typeof value["projectID"] === "string" ? { projectID: value["projectID"] } : {}),
  };
};

const dataOf = (body: unknown): unknown => (isRecord(body) ? body["data"] : undefined);

const sessionList = (body: unknown): ReadonlyArray<OpenCodeSessionInfo> => {
  const list = dataOf(body);
  return Array.isArray(list)
    ? list.flatMap((each) => {
        const info = sessionInfo(each);
        return info === undefined ? [] : [info];
      })
    : [];
};

const serversIn = (documents: unknown): ReadonlyArray<OpenCodeConfiguredServer> => {
  if (!Array.isArray(documents)) throw new OpenCodeRequestError(0, "OpenCode gave no config");
  const found = new Map<string, Readonly<Record<string, unknown>>>();
  for (const document of documents) {
    const info = isRecord(document) ? document["info"] : undefined;
    const mcp = isRecord(info) ? info["mcp"] : undefined;
    const servers = isRecord(mcp) ? mcp["servers"] : undefined;
    for (const [name, server] of Object.entries(isRecord(servers) ? servers : {}))
      if (isRecord(server)) found.set(name, server);
  }
  return [...found].map(([name, { disabled, url }]) => ({
    name,
    ...(typeof url === "string" ? { url } : {}),
    ...(disabled === true ? { disabled: true as const } : {}),
  }));
};

const sessionPath = (sessionId: string) => `/api/session/${encodeURIComponent(sessionId)}`;

const instructionsPath = (sessionId: string) =>
  `/api/experimental/session/${encodeURIComponent(sessionId)}/instructions/entries/gram`;

const listOf = <A>(value: unknown, read: (each: unknown) => A | undefined): ReadonlyArray<A> =>
  (Array.isArray(value) ? value : []).flatMap((each: unknown) => {
    const found = read(each);
    return found === undefined ? [] : [found];
  });

const messageOf = (value: unknown): OpenCodeMessage | undefined =>
  isRecord(value) && typeof value["id"] === "string" && typeof value["type"] === "string"
    ? { id: value["id"], type: value["type"] }
    : undefined;

const savedOf = (value: unknown): OpenCodeSavedPermission | undefined =>
  isRecord(value) &&
  typeof value["id"] === "string" &&
  typeof value["action"] === "string" &&
  typeof value["resource"] === "string"
    ? { id: value["id"], action: value["action"], resource: value["resource"] }
    : undefined;

const commandOf = (value: unknown): OpenCodeCommand | undefined =>
  isRecord(value) && typeof value["name"] === "string"
    ? {
        name: value["name"],
        ...(typeof value["description"] === "string" ? { description: value["description"] } : {}),
      }
    : undefined;

const mcpStatusOf = (value: unknown): OpenCodeMcpStatus | undefined => {
  if (!isRecord(value) || typeof value["name"] !== "string") return undefined;
  const status = isRecord(value["status"]) ? value["status"] : {};
  return {
    name: value["name"],
    status: typeof status["status"] === "string" ? status["status"] : "pending",
    ...(typeof status["error"] === "string" ? { error: status["error"] } : {}),
  };
};

const contextOf = (value: unknown): OpenCodeContext | undefined => {
  const window = isRecord(value) ? value["window"] : undefined;
  if (!isRecord(window) || typeof window["measured"] !== "number") return undefined;
  return {
    tokens: window["measured"],
    ...(typeof window["limit"] === "number" && window["limit"] > 0
      ? { limit: window["limit"] }
      : {}),
    ...(typeof window["compactionTrigger"] === "number"
      ? { compactsAt: window["compactionTrigger"] }
      : {}),
  };
};

const PAGE = "200";
const at = (directory: string) => ({ "location[directory]": directory });

const withoutTrailingSlashes = (url: string): string => {
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") end--;
  return url.slice(0, end);
};

export const makeOpenCodeClient = (options: OpenCodeClientOptions): OpenCodeClient => {
  const send = options.fetch ?? ((url, init) => fetch(url, init));
  const base = withoutTrailingSlashes(options.baseUrl);
  const auth = `Basic ${Buffer.from(`opencode:${options.password}`).toString("base64")}`;

  const call = async (
    method: string,
    path: string,
    body?: unknown,
    query?: Readonly<Record<string, string>>,
  ): Promise<unknown> => {
    const url = new URL(`${base}${path}`);
    for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);
    const response = await send(url.href, {
      method,
      headers: {
        authorization: auth,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      let detail = "";
      try {
        const answer: unknown = await response.json();
        const message = isRecord(answer)
          ? (answer["message"] ??
            (isRecord(answer["error"]) ? answer["error"]["message"] : undefined))
          : undefined;
        if (typeof message === "string") detail = `: ${message}`;
      } catch (_noJsonBodyTheStatusSaysEnough) {}
      throw new OpenCodeRequestError(
        response.status,
        `OpenCode answered ${response.status} to ${method} ${path}${detail}`,
      );
    }
    const text = await response.text();
    return text === "" ? undefined : (JSON.parse(text) as unknown);
  };

  return {
    createSession: async ({ directory, model, agent, permissions }) => {
      const created = sessionInfo(
        dataOf(
          await call("POST", "/api/session", {
            location: { directory },
            ...(model === undefined ? {} : { model }),
            ...(agent === undefined ? {} : { agent }),
            ...(permissions === undefined ? {} : { permissions }),
          }),
        ),
      );
      if (created === undefined) throw new OpenCodeRequestError(0, "OpenCode made no session");
      return created;
    },
    getSession: async (sessionId) => {
      try {
        return sessionInfo(dataOf(await call("GET", sessionPath(sessionId))));
      } catch (error) {
        if (error instanceof OpenCodeRequestError && error.status === 404) return undefined;
        throw error;
      }
    },
    listSessions: async (directory, limit) =>
      sessionList(
        await call("GET", "/api/session", undefined, {
          directory,
          limit: String(limit),
          order: "desc",
        }),
      ),
    children: async (sessionId) =>
      sessionList(
        await call("GET", "/api/session", undefined, { parentID: sessionId, limit: "1000" }),
      ),
    configuredServers: async (directory) =>
      serversIn(await call("GET", "/api/config", undefined, { "location[directory]": directory })),
    prompt: async (sessionId, text, prompt = {}) => {
      await call("POST", `${sessionPath(sessionId)}/prompt`, { text, ...prompt });
    },
    command: async (sessionId, name, text, prompt = {}) => {
      await call("POST", `${sessionPath(sessionId)}/command`, { name, text, ...prompt });
    },
    compact: async (sessionId) => {
      await call("POST", `${sessionPath(sessionId)}/compact`, {});
    },
    commands: async (directory) =>
      listOf(dataOf(await call("GET", "/api/command", undefined, at(directory))), commandOf),
    messages: async (sessionId) => {
      const all: Array<OpenCodeMessage> = [];
      let query: Record<string, string> = { limit: PAGE, order: "asc" };
      for (;;) {
        const page = await call("GET", `${sessionPath(sessionId)}/message`, undefined, query);
        const found = listOf(dataOf(page), messageOf);
        all.push(...found);
        const cursor = isRecord(page) && isRecord(page["cursor"]) ? page["cursor"] : {};
        if (found.length < Number(PAGE) || typeof cursor["next"] !== "string") return all;
        query = { limit: PAGE, cursor: cursor["next"] };
      }
    },
    fork: async (sessionId, before) => {
      const forked = sessionInfo(
        dataOf(
          await call(
            "POST",
            `${sessionPath(sessionId)}/fork`,
            before === undefined ? {} : { before },
          ),
        ),
      );
      if (forked === undefined) throw new OpenCodeRequestError(0, "OpenCode made no fork");
      return forked;
    },
    move: async (sessionId, directory) => {
      await call("POST", `${sessionPath(sessionId)}/move`, { directory });
    },
    revert: async (sessionId, messageID) => {
      await call("POST", `${sessionPath(sessionId)}/revert/stage`, { messageID, files: false });
      await call("POST", `${sessionPath(sessionId)}/revert/commit`);
    },
    setInstructions: async (sessionId, value) => {
      await call("PUT", instructionsPath(sessionId), { value });
    },
    clearInstructions: async (sessionId) => {
      await call("DELETE", instructionsPath(sessionId));
    },
    deleteSession: async (sessionId) => {
      await call("DELETE", sessionPath(sessionId));
    },
    context: async (sessionId) =>
      contextOf(
        dataOf(
          await call(
            "GET",
            `/api/experimental/session/${encodeURIComponent(sessionId)}/context/usage`,
          ),
        ),
      ),
    savedPermissions: async (projectID) =>
      listOf(dataOf(await call("GET", "/api/permission/saved", undefined, { projectID })), savedOf),
    forgetPermission: async (id) => {
      await call("DELETE", `/api/permission/saved/${encodeURIComponent(id)}`);
    },
    forms: async (sessionId) =>
      listOf(dataOf(await call("GET", `${sessionPath(sessionId)}/form`)), formOf),
    answerForm: async (sessionId, formId, answer) => {
      await call("POST", `${sessionPath(sessionId)}/form/${encodeURIComponent(formId)}/reply`, {
        answer,
      });
    },
    cancelForm: async (sessionId, formId) => {
      await call("DELETE", `${sessionPath(sessionId)}/form/${encodeURIComponent(formId)}`);
    },
    mcpServers: async (directory) =>
      listOf(dataOf(await call("GET", "/api/mcp", undefined, at(directory))), mcpStatusOf),
    connectMcp: async (directory, name) => {
      const path = `/api/experimental/mcp/${encodeURIComponent(name)}/connect`;
      await call("POST", path, undefined, at(directory));
    },
    disconnectMcp: async (directory, name) => {
      const path = `/api/experimental/mcp/${encodeURIComponent(name)}/disconnect`;
      await call("POST", path, undefined, at(directory));
    },
    interrupt: async (sessionId) => {
      await call("POST", `${sessionPath(sessionId)}/interrupt`);
    },
    setPermissions: async (sessionId, rules) => {
      await call("PATCH", sessionPath(sessionId), { permissions: rules });
    },
    setAgent: async (sessionId, agent) => {
      await call("POST", `${sessionPath(sessionId)}/agent`, { agent });
    },
    setModel: async (sessionId, model) => {
      await call("POST", `${sessionPath(sessionId)}/model`, { model });
    },
    permissions: async (sessionId) => {
      const list = dataOf(await call("GET", `${sessionPath(sessionId)}/permission`));
      return Array.isArray(list)
        ? list.flatMap((each) => {
            const permission = permissionOf(each);
            return permission === undefined ? [] : [permission];
          })
        : [];
    },
    reply: async (sessionId, requestId, decision, message) => {
      await call(
        "POST",
        `${sessionPath(sessionId)}/permission/${encodeURIComponent(requestId)}/reply`,
        { decision, ...(message === undefined ? {} : { message }) },
      );
    },
    models: async (directory) => {
      const list = dataOf(await call("GET", "/api/model", undefined, { directory }));
      return Array.isArray(list)
        ? list.filter(
            (each): each is OpenCodeModel =>
              isRecord(each) &&
              typeof each["id"] === "string" &&
              typeof each["providerID"] === "string" &&
              typeof each["name"] === "string",
          )
        : [];
    },
    subscribe: async (onEvent, signal) => {
      const response = await send(`${base}/api/event`, {
        method: "GET",
        headers: { authorization: auth, accept: "text/event-stream" },
        signal,
      });
      if (!response.ok || response.body === null)
        throw new OpenCodeRequestError(response.status, "OpenCode's event stream didn't open");
      let buffer = "";
      try {
        for await (const text of response.body.pipeThrough(new TextDecoderStream())) {
          buffer += text;
          let end = buffer.indexOf("\n\n");
          while (end !== -1) {
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            const data = block
              .split("\n")
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice(5).replace(/^ /, ""))
              .join("\n");
            const event = data === "" ? undefined : parseEvent(data);
            if (event !== undefined) onEvent(event);
            end = buffer.indexOf("\n\n");
          }
        }
      } catch (error) {
        if (signal.aborted) return;
        throw error;
      }
    },
  };
};

import { type GatewayProfile, MessageId, ProfileId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import type { OpenCodeClient } from "./client.ts";
import type {
  OpenCodeEvent,
  OpenCodeMcpStatus,
  OpenCodeMessage,
  OpenCodeSavedPermission,
} from "./protocol.ts";
import type { OpenCodeServer, StartOpenCodeServer } from "./server.ts";
import { makeOpenCodeHost, type OpenCodeHostConfig } from "./session.ts";

const Inline = Schema.Struct({
  mcp: Schema.optionalKey(
    Schema.Struct({
      servers: Schema.optionalKey(
        Schema.Struct({
          docs: Schema.optionalKey(Schema.Struct({ disabled: Schema.optionalKey(Schema.Boolean) })),
        }),
      ),
    }),
  ),
});
const decodeInline = Schema.decodeUnknownSync(Schema.fromJsonString(Inline));

const WINDOW = { limit: 200_000, compactsAt: 170_000 };

/** A server stood in for `opencode serve`: it records calls and plays the events it is handed. */
export const standIn = () => {
  const calls: Array<readonly [string, ...Array<unknown>]> = [];
  const started: Array<StartOpenCodeServer> = [];
  let emit: ((event: OpenCodeEvent) => void) | undefined;
  const stopped: Array<number> = [];
  const failPermissions = { on: false };
  const stubborn = { on: false };
  const theirs = (inline: string | undefined) => {
    const turnedOff = decodeInline(inline ?? "{}").mcp?.servers?.docs?.disabled === true;
    return turnedOff && !stubborn.on
      ? []
      : [{ name: "docs", url: "https://docs.example.test/mcp" }];
  };
  const saved: Array<OpenCodeSavedPermission> = [];
  const servers: Array<OpenCodeMcpStatus> = [];
  const history = new Map<string, ReadonlyArray<OpenCodeMessage>>();
  const failing = new Set<string>();
  const directory: { of?: string } = {};
  const room = { known: true };
  const record = (name: string, args: ReadonlyArray<unknown>): void => {
    calls.push([name, ...args]);
    if (failing.has(name)) throw new Error(`${name} refused`);
  };
  const client: OpenCodeClient = {
    createSession: async (input) => {
      calls.push(["createSession", input]);
      return { id: "ses_1", projectID: "prj_1" };
    },
    getSession: async (id) => {
      calls.push(["getSession", id]);
      if (id === "ses_child") return { id, parentID: "ses_1" };
      if (id === "ses_stranger") return { id, parentID: "ses_other" };
      if (id === "ses_fork") return { id, projectID: "prj_1", forkedFrom: "ses_old" };
      return id === "ses_old"
        ? {
            id,
            projectID: "prj_1",
            ...(directory.of === undefined ? {} : { directory: directory.of }),
          }
        : undefined;
    },
    listSessions: async () => [{ id: "ses_1", title: "Fix it", updated: 7, directory: "/w" }],
    children: async (id) => (id === "ses_1" ? [{ id: "ses_kid" }] : []),
    configuredServers: async () => [],
    prompt: async (sessionId, text, options = {}) =>
      record("prompt", [sessionId, text, ...(Object.keys(options).length === 0 ? [] : [options])]),
    command: async (...args) => record("command", args),
    compact: async (...args) => record("compact", args),
    commands: async () => [
      { name: "review", description: "review changes" },
      { name: "automation" },
      { name: "ship" },
    ],
    messages: async (id) => history.get(id) ?? [],
    fork: async (...args) => {
      record("fork", args);
      return { id: "ses_fork", projectID: "prj_1", forkedFrom: args[0] };
    },
    move: async (...args) => record("move", args),
    revert: async (...args) => record("revert", args),
    setInstructions: async (...args) => record("setInstructions", args),
    clearInstructions: async (...args) => record("clearInstructions", args),
    deleteSession: async (...args) => record("deleteSession", args),
    context: async () => ({ tokens: 0, ...(room.known ? WINDOW : {}) }),
    savedPermissions: async () => {
      if (failing.has("savedPermissions")) throw new Error("savedPermissions refused");
      return [...saved];
    },
    forgetPermission: async (id) => {
      record("forgetPermission", [id]);
      const at = saved.findIndex((each) => each.id === id);
      if (at !== -1) saved.splice(at, 1);
    },
    forms: async () => [],
    answerForm: async (...args) => record("answerForm", args),
    cancelForm: async (...args) => record("cancelForm", args),
    mcpServers: async () => [...servers],
    connectMcp: async (...args) => record("connectMcp", args),
    disconnectMcp: async (...args) => record("disconnectMcp", args),
    interrupt: async (...args) => void calls.push(["interrupt", ...args]),
    setPermissions: async (...args) => {
      calls.push(["setPermissions", ...args]);
      if (failPermissions.on) throw new Error("PATCH refused");
    },
    setAgent: async (...args) => void calls.push(["setAgent", ...args]),
    setModel: async (...args) => void calls.push(["setModel", ...args]),
    permissions: async () => [],
    reply: async (...args) => void calls.push(["reply", ...args]),
    models: async () => [],
    subscribe: (onEvent, signal) =>
      new Promise((resolve) => {
        emit = onEvent;
        onEvent({ type: "server.connected", data: {} });
        signal.addEventListener("abort", () => resolve());
      }),
  };
  const start = async (input: StartOpenCodeServer): Promise<OpenCodeServer> => {
    started.push(input);
    const n = started.length;
    return {
      url: "http://127.0.0.1:1",
      client: {
        ...client,
        configuredServers: async () => theirs(input.env["OPENCODE_CONFIG_CONTENT"]),
      },
      pid: 100 + n,
      alive: () => !stopped.includes(n),
      stop: async () => void stopped.push(n),
    };
  };
  return {
    calls,
    started,
    stopped,
    start,
    failPermissions,
    stubborn,
    saved,
    servers,
    history,
    room,
    failing,
    directory,
    emit: (event: OpenCodeEvent) => emit?.(event),
  };
};

export const PROFILE: GatewayProfile = {
  id: ProfileId.make("openrouter"),
  name: "OpenRouter",
  baseURL: "https://openrouter.ai/api/v1",
  kind: "openrouter",
  keyRef: "profile:openrouter",
  models: [
    { id: "openai/gpt-5", name: "GPT-5", contextWindow: 400_000 },
    { id: "anthropic/claude-sonnet-4.5", name: "Claude Sonnet 4.5" },
    { id: "~anthropic/claude-latest", name: "Claude latest" },
    { id: "moonshotai/kimi-k2", name: "Kimi K2" },
  ],
};

export const hostWith = (
  stand: ReturnType<typeof standIn>,
  config: Partial<OpenCodeHostConfig> = {},
) => {
  let n = 0;
  return makeOpenCodeHost({
    binary: Effect.succeed("/bin/opencode"),
    env: Effect.succeed({ PATH: "/bin" }),
    credentials: () => Effect.succeed({ profile: PROFILE, key: Redacted.make("sk-or-test") }),
    start: stand.start,
    newMessageId: () => MessageId.make(`m${++n}`),
    ...config,
  });
};

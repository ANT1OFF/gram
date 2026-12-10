import { appendFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { record } from "../acp/json.ts";

const pastCwd = () => process.env["FAKE_COPILOT_PAST_CWD"] ?? process.env["HOME"] ?? "";
const pastSession = (cwd: string, sessionId = "past-1") => ({
  sessionId,
  startTime: "2026-12-01T10:00:00.000Z",
  modifiedTime: sessionId === "past-1" ? "2026-12-02T10:00:00.000Z" : "2026-12-03T10:00:00.000Z",
  summary: "Fix the build",
  isRemote: false,
  context: { cwd, branch: "main" },
});
const at = (n: number) => `2026-12-01T10:00:0${n}.000Z`;
const pastEvents = () => [
  {
    id: "e1",
    parentId: null,
    timestamp: at(1),
    type: "user.message",
    data: { content: "Fix the build" },
  },
  {
    id: "e2",
    parentId: "e1",
    timestamp: at(2),
    type: "tool.execution_start",
    data: { toolCallId: "t1", toolName: "bash", arguments: { command: "make" } },
  },
  {
    id: "e3",
    parentId: "e2",
    timestamp: at(3),
    type: "tool.execution_complete",
    data: { toolCallId: "t1", success: true, result: { content: "ok" } },
  },
  {
    id: "e4",
    parentId: "e3",
    timestamp: at(4),
    agentId: "sub-1",
    type: "assistant.message",
    data: { messageId: "s1", content: "a sub-agent's words" },
  },
  {
    id: "e5",
    parentId: "e3",
    timestamp: at(5),
    type: "assistant.message",
    data: { messageId: "a1", content: "The build passes now." },
  },
];

/**
 * A stand-in for the Copilot runtime, for tests: it speaks the SDK's JSON-RPC over stdio
 * (`Content-Length` frames, protocol 4) and plays a scripted turn for each prompt, chosen by its
 * first word. It records every request and the names in its environment to the file
 * `FAKE_COPILOT_RECORD` names. No network, no sign-in, no real runtime.
 *
 * - `hello`: reasoning, two text deltas, the final message, usage and context size, idle.
 * - `run: <command>`: a shell call that asks for permission and runs only if approved.
 * - `read: <path>`: a read that asks for permission.
 * - `wait`: text, then nothing until an abort (`idle` with `aborted`) or a steer (`immediate`).
 * - `fail`: a `session.error`.
 * - `ask: <question>`: asks the person (`userInput.request`, choices red and blue, no free text)
 *   and replies with the answer.
 * - `plan`: asks to leave plan mode (`exitPlanMode.request`) and replies with the review.
 *
 * It keeps one past session, `past-1`, run in its `HOME` (or `FAKE_COPILOT_PAST_CWD`), whose
 * history has a tool call and a sub-agent's reply; another, `past-2`, ran elsewhere.
 *
 * As the real runtime does, it offers `ask_user` and `exit_plan_mode` only when the client said
 * it would answer them (`interaction.requestUserInput`, `requestExitPlanMode`); otherwise the
 * tool "does not exist".
 *
 * `FAKE_COPILOT_VERSION` sets the version it reports, `FAKE_COPILOT_AUTH` its sign-in (`user`,
 * `gh-cli`, `none`, or `home`: signed in while its home holds the `config.json` its device-code
 * sign-in writes once plain-text storage is allowed, and sign-out deletes), and `FAKE_COPILOT_MCP` (comma-separated) MCP servers of its own that each
 * session loads, as its built-in GitHub server would, until one is disabled.
 * `FAKE_COPILOT_MCP_STUCK` names one that won't turn off, and `FAKE_COPILOT_HANG` a method it
 * never answers. The sign-in's knobs: `FAKE_COPILOT_NO_CONSENT=1` stores the sign-in without asking
 * about the file, `FAKE_COPILOT_IGNORE_DECLINE=1` stores it after a no, `FAKE_COPILOT_LOGOUT_KEEPS=1` signs out without deleting it, and
 * `FAKE_COPILOT_ENV_ACCOUNT=1` also lists an account found through the environment, and
 * `FAKE_COPILOT_PERSIST_ON_EXIT=1` writes it back as it exits if it started signed in. It exits
 * once its input closes, as the real runtime does.
 */
export const runFakeRuntime = (): void => {
  type Json = Record<string, unknown>;
  const recordFile = process.env["FAKE_COPILOT_RECORD"];
  const note = (entry: Json) => {
    if (recordFile !== undefined) appendFileSync(recordFile, `${JSON.stringify(entry)}\n`);
  };
  note({
    kind: "start",
    pid: process.pid,
    args: process.argv.slice(2),
    env: Object.keys(process.env).toSorted(),
    copilotHome: process.env["COPILOT_HOME"],
    ghConfigDir: process.env["GH_CONFIG_DIR"],
    keytarOff: process.env["COPILOT_DISABLE_KEYTAR"],
  });

  const write = (message: Json) => {
    const body = JSON.stringify({ jsonrpc: "2.0", ...message });
    process.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  };
  let eventId = 0;
  const emit = (sessionId: string, type: string, data: Json, ephemeral = false) =>
    write({
      method: "session.event",
      params: {
        sessionId,
        event: {
          id: `event-${++eventId}`,
          parentId: null,
          timestamp: new Date().toISOString(),
          type,
          data,
          ...(ephemeral ? { ephemeral: true } : {}),
        },
      },
    });

  const permissions = new Map<string, (result: Json) => void>();
  let offers = { requestUserInput: false, requestExitPlanMode: false };
  const calls = new Map<
    number,
    { resolve: (result: Json) => void; reject: (error: Json) => void }
  >();
  let callId = 0;
  const callClient = (method: string, params: Json) =>
    new Promise<Json>((resolve, reject) => {
      const id = ++callId + 1_000_000;
      calls.set(id, { resolve, reject });
      write({ id, method, params });
    });
  let permissionId = 0;
  const ask = (sessionId: string, permissionRequest: Json) =>
    new Promise<Json>((resolve) => {
      const requestId = `perm-${++permissionId}`;
      permissions.set(requestId, resolve);
      emit(sessionId, "permission.requested", { requestId, permissionRequest });
    });

  let waiting: { readonly sessionId: string; readonly end: (aborted: boolean) => void } | undefined;

  const reply = (sessionId: string, messageId: string, text: string) => {
    emit(sessionId, "assistant.message_delta", { messageId, deltaContent: text }, true);
    emit(sessionId, "assistant.message", { messageId, content: text });
  };

  const tool = async (sessionId: string, call: string, request: Json, name: string) => {
    emit(sessionId, "tool.execution_start", {
      toolCallId: call,
      toolName: name,
      arguments: request,
    });
    const decision = await ask(sessionId, { ...request, toolCallId: call });
    const approved = String(decision["kind"]).startsWith("approve");
    emit(
      sessionId,
      "tool.execution_complete",
      approved
        ? { toolCallId: call, success: true, result: { content: "done" } }
        : { toolCallId: call, success: false, error: { message: "denied" } },
    );
  };

  const play = async (sessionId: string, prompt: string) => {
    emit(sessionId, "assistant.turn_start", { turnId: "turn" }, true);
    const [word = "", ...rest] = prompt.split(" ");
    const argument = rest.join(" ");
    switch (word) {
      case "hello":
        emit(
          sessionId,
          "assistant.reasoning_delta",
          { reasoningId: "r1", deltaContent: "thinking" },
          true,
        );
        emit(sessionId, "assistant.message_delta", { messageId: "m1", deltaContent: "Hi" }, true);
        emit(
          sessionId,
          "assistant.message_delta",
          { messageId: "m1", deltaContent: " there" },
          true,
        );
        emit(sessionId, "assistant.message", { messageId: "m1", content: "Hi there" });
        emit(
          sessionId,
          "assistant.usage",
          { model: "gpt-test", inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cost: 1 },
          true,
        );
        emit(
          sessionId,
          "session.usage_info",
          { currentTokens: 120, tokenLimit: 1000, messagesLength: 2 },
          true,
        );
        break;
      case "run:":
        await tool(
          sessionId,
          "call-1",
          {
            kind: "shell",
            fullCommandText: argument,
            intention: "Run it",
            commands: [{ identifier: argument.split(" ")[0] ?? "", readOnly: false }],
            canOfferSessionApproval: true,
            hasWriteFileRedirection: false,
            possiblePaths: [],
            possibleUrls: [],
          },
          "bash",
        );
        reply(sessionId, "m2", "ran it");
        break;
      case "read:":
        await tool(
          sessionId,
          "call-2",
          { kind: "read", path: argument, intention: "Look" },
          "view",
        );
        reply(sessionId, "m3", "read it");
        break;
      case "wait":
        emit(
          sessionId,
          "assistant.message_delta",
          { messageId: "m4", deltaContent: "working" },
          true,
        );
        if (!(await new Promise<boolean>((end) => (waiting = { sessionId, end })))) {
          emit(
            sessionId,
            "assistant.message_delta",
            { messageId: "m4", deltaContent: " (steered)" },
            true,
          );
          break;
        }
        emit(sessionId, "abort", { reason: "user_initiated" });
        emit(sessionId, "session.idle", { aborted: true }, true);
        return;
      case "fail":
        emit(sessionId, "session.error", { errorType: "model", message: "the model said no" });
        return;
      case "ask:": {
        if (!offers.requestUserInput) {
          reply(sessionId, "m5", "Tool 'ask_user' does not exist.");
          break;
        }
        const answer = await callClient("userInput.request", {
          sessionId,
          question: argument,
          choices: ["red", "blue"],
          allowFreeform: false,
        }).catch((error: unknown) => ({ failed: String(error) }));
        reply(sessionId, "m5", `answer ${JSON.stringify(answer)}`);
        break;
      }
      case "plan": {
        if (!offers.requestExitPlanMode) {
          reply(sessionId, "m6", "Tool 'exit_plan_mode' does not exist.");
          break;
        }
        const result = await callClient("exitPlanMode.request", {
          sessionId,
          summary: "Do the thing",
          planContent: "1. Do the thing",
          actions: ["exit_only", "interactive", "autopilot"],
          recommendedAction: "autopilot",
        });
        reply(sessionId, "m6", `plan ${JSON.stringify(result)}`);
        break;
      }
      default:
        reply(sessionId, "m5", `heard: ${prompt}`);
    }
    emit(sessionId, "session.idle", {}, true);
  };

  const own = (process.env["FAKE_COPILOT_MCP"] ?? "").split(",").filter((name) => name !== "");
  const stuck = process.env["FAKE_COPILOT_MCP_STUCK"];
  const disabled = new Set<string>();
  let given: ReadonlyArray<string> = [];

  const credentials = join(process.env["COPILOT_HOME"] ?? ".", "config.json");
  let sent = 0;
  const handle = (method: string, params: Json): unknown => {
    const sessionId = String(params["sessionId"] ?? "");
    switch (method) {
      case "connect":
        return { protocolVersion: 4 };
      case "ping":
        return { message: "pong", timestamp: new Date().toISOString(), protocolVersion: 4 };
      case "status.get":
        return { version: process.env["FAKE_COPILOT_VERSION"] ?? "1.0.123", protocolVersion: 4 };
      case "session.mcp.list":
        return {
          servers: [...given, ...own].map((name) => ({
            name,
            status: disabled.has(name) && name !== stuck ? "disabled" : "connected",
          })),
        };
      case "session.mcp.disable":
        disabled.add(String(params["serverName"]));
        return {};
      case "account.deviceCodeLogin.begin":
        return {
          flowId: "flow-1",
          step: {
            kind: "device-code",
            userCode: "ABCD-1234",
            verificationUri:
              process.env["FAKE_COPILOT_DEVICE_PAGE"] ?? "https://github.com/login/device",
            expiresIn: 900,
            interval: 5,
          },
        };
      case "account.deviceCodeLogin.advance": {
        const allow = params["allowPlaintext"];
        if (allow === undefined && process.env["FAKE_COPILOT_NO_CONSENT"] === "1") {
          writeFileSync(credentials, JSON.stringify({ fake: true }));
          return {
            kind: "completed",
            result: { status: "completed", host: "https://github.com", login: "octo-test" },
          };
        }
        if (allow === undefined)
          return { kind: "completed", result: { status: "needs-plaintext-consent" } };
        if (allow !== true && process.env["FAKE_COPILOT_IGNORE_DECLINE"] !== "1")
          return { kind: "completed", result: { status: "declined" } };
        writeFileSync(credentials, JSON.stringify({ fake: true }));
        return {
          kind: "completed",
          result: { status: "completed", host: "https://github.com", login: "octo-test" },
        };
      }
      case "account.logoutCurrent": {
        if (process.env["FAKE_COPILOT_LOGOUT_KEEPS"] === "1") return false;
        const had = existsSync(credentials);
        rmSync(credentials, { force: true });
        return had;
      }
      case "account.list":
        return [
          ...(existsSync(credentials)
            ? [
                {
                  accountId: "account-1",
                  host: "https://github.com",
                  login: "octo-test",
                  kind: "github",
                  supportsInference: true,
                },
              ]
            : []),
          ...(process.env["FAKE_COPILOT_ENV_ACCOUNT"] === "1"
            ? [
                {
                  accountId: "env-account",
                  host: "https://github.com",
                  login: "octo-env",
                  kind: "github",
                  supportsInference: true,
                  authSource: "GH_TOKEN",
                },
              ]
            : []),
        ];
      case "account.logout":
        if (process.env["FAKE_COPILOT_LOGOUT_KEEPS"] !== "1") rmSync(credentials, { force: true });
        return { hasMoreUsers: false };
      case "auth.getStatus": {
        const configured = process.env["FAKE_COPILOT_AUTH"] ?? "user";
        const auth =
          configured === "home" ? (existsSync(credentials) ? "user" : "none") : configured;
        return auth === "none"
          ? { isAuthenticated: false }
          : { isAuthenticated: true, authType: auth, login: "octo-test" };
      }
      case "models.list":
        return {
          models: [
            {
              id: "gpt-test",
              name: "GPT Test",
              capabilities: { supports: { vision: true, reasoningEffort: true }, limits: {} },
              supportedReasoningEfforts: ["low", "high", "ultra"],
            },
            {
              id: "off",
              name: "Off",
              capabilities: { supports: {} },
              policy: { state: "disabled" },
            },
          ],
        };
      case "account.getQuota":
        return {
          quotaSnapshots: {
            premium_interactions: {
              isUnlimitedEntitlement: false,
              entitlementRequests: 300,
              usedRequests: 285,
              remainingPercentage: 5,
              overage: 0,
              overageAllowedWithExhaustedQuota: false,
              usageAllowedWithExhaustedQuota: false,
              resetDate: "2027-01-01T00:00:00.000Z",
            },
            chat: {
              isUnlimitedEntitlement: true,
              entitlementRequests: -1,
              usedRequests: 0,
              remainingPercentage: 100,
              overage: 0,
              overageAllowedWithExhaustedQuota: false,
              usageAllowedWithExhaustedQuota: true,
            },
          },
        };
      case "session.create":
      case "session.resume": {
        given = Object.keys(record(record(params["mcp"])["servers"]));
        const interaction = record(params["interaction"]);
        offers = {
          requestUserInput: interaction["requestUserInput"] === true,
          requestExitPlanMode: interaction["requestExitPlanMode"] === true,
        };
        return { sessionId, workspacePath: process.cwd() };
      }
      case "session.list":
        return { sessions: [pastSession(pastCwd()), pastSession("/elsewhere", "past-2")] };
      case "session.getMetadata": {
        const id = String(params["sessionId"]);
        return id === "past-1" ? { session: pastSession(pastCwd()) } : {};
      }
      case "sessions.readPersistedEvents":
        if (params["sessionId"] !== "past-1") throw new Error("no such session");
        return { events: pastEvents(), cursor: "end", hasMore: false, cursorStatus: "ok" };
      case "sessions.fork":
        return { sessionId: `forked-${sessionId}` };
      case "session.send": {
        const prompt = String(params["prompt"] ?? "");
        if (params["mode"] === "immediate" && waiting !== undefined) {
          const { end } = waiting;
          waiting = undefined;
          end(false);
        } else setImmediate(() => void play(sessionId, prompt));
        return { messageId: `user-${++sent}` };
      }
      case "session.abort": {
        const turn = waiting;
        waiting = undefined;
        turn?.end(true);
        return {};
      }
      case "session.permissions.handlePendingPermissionRequest": {
        const id = String(params["requestId"]);
        permissions.get(id)?.(params["result"] as Json);
        permissions.delete(id);
        return { success: true };
      }
      default:
        return {};
    }
  };

  let buffer = Buffer.alloc(0);
  process.stdin.on("data", (data: Buffer) => {
    buffer = Buffer.concat([buffer, data]);
    for (;;) {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      const length = Number(
        /Content-Length: (\d+)/i.exec(buffer.subarray(0, headerEnd).toString())?.[1],
      );
      if (buffer.length < headerEnd + 4 + length) return;
      const body = buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString();
      buffer = buffer.subarray(headerEnd + 4 + length);
      const message = JSON.parse(body) as Json;
      const method = message["method"];
      if (typeof method !== "string") {
        const waiter = calls.get(Number(message["id"]));
        calls.delete(Number(message["id"]));
        if (message["error"] !== undefined) waiter?.reject(message["error"] as Json);
        else waiter?.resolve((message["result"] ?? {}) as Json);
        continue;
      }
      const params = (message["params"] ?? {}) as Json;
      note({ kind: "request", method, params });
      if (method === process.env["FAKE_COPILOT_HANG"]) continue;
      let result: unknown;
      try {
        result = handle(method, params);
      } catch (error) {
        if (message["id"] !== undefined)
          write({ id: message["id"], error: { code: -32000, message: String(error) } });
        continue;
      }
      if (message["id"] !== undefined) write({ id: message["id"], result });
    }
  });
  const signedInAtStart = existsSync(credentials);
  process.stdin.on("end", () => {
    if (process.env["FAKE_COPILOT_PERSIST_ON_EXIT"] === "1" && signedInAtStart)
      writeFileSync(credentials, JSON.stringify({ fake: true, rewritten: true }));
    process.exit(0);
  });
};

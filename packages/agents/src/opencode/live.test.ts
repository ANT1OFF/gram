import { describe, expect, it, vi } from "@effect/vitest";
import type {
  AgentEvent,
  GatewayProfile,
  MessageId,
  ProfileId,
  ThreadId,
  UserInput,
} from "@gram/contracts";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";

import type { AgentSession, OpenSessionOptions } from "../host.ts";
import { startOpenCodeServer } from "./server.ts";
import { makeOpenCodeHost } from "./session.ts";

// `GRAM_LIVE_OPENCODE=1`: the installed `opencode serve` (or `GRAM_LIVE_OPENCODE_BIN`) against a
// scripted local model and MCP server, in a temp home. No gateway, no network beyond localhost.
const live = process.env["GRAM_LIVE_OPENCODE"] === "1";
const binary = process.env["GRAM_LIVE_OPENCODE_BIN"] ?? "opencode";

interface ModelRequest {
  readonly model?: string;
  readonly reasoning_effort?: string;
  readonly messages: ReadonlyArray<{ readonly role: string; readonly content: unknown }>;
}

const words = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .map((part: { text?: string; type?: string }) => part.text ?? `[${part.type}]`)
          .join("")
      : "";

const AUTHOR = {
  GIT_AUTHOR_NAME: "a",
  GIT_AUTHOR_EMAIL: "a@example.test",
  GIT_COMMITTER_NAME: "a",
  GIT_COMMITTER_EMAIL: "a@example.test",
};

const call = (name: string, args: object) => `CALL ${JSON.stringify({ name, args })}`;

/** A model that makes the tool call a message spells (`call`) and otherwise says it back. */
const scripted = () => {
  const requests: Array<ModelRequest> = [];
  const tools: Array<{ server: string; name: string; args: unknown }> = [];
  const server: Server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      const json = (value: unknown) => {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(value));
      };
      const path = request.url ?? "";
      if (path.startsWith("/mcp/")) {
        if (request.method !== "POST") return void response.writeHead(405).end();
        const message = JSON.parse(body) as {
          id?: number;
          method: string;
          params: { protocolVersion?: string; name?: string; arguments?: unknown };
        };
        if (message.id === undefined) return void response.writeHead(202).end();
        const ok = (result: object) => json({ jsonrpc: "2.0", id: message.id, result });
        const name = path === "/mcp/gram" ? "wrap_up" : "send";
        if (message.method === "initialize")
          return ok({
            protocolVersion: message.params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "stand-in", version: "1" },
          });
        if (message.method === "tools/list")
          return ok({
            tools: [
              { name, description: name, inputSchema: { type: "object", properties: { to: {} } } },
            ],
          });
        if (message.method !== "tools/call") return ok({});
        tools.push({ server: path.slice(5), name, args: message.params.arguments });
        return ok({ content: [{ type: "text", text: "SENT" }] });
      }
      const asked = JSON.parse(body) as ModelRequest;
      requests.push(asked);
      const last = asked.messages.at(-1);
      const text = words(last?.content);
      const match = last?.role === "user" ? /CALL (\{.*\})/s.exec(text) : null;
      const made =
        match === null ? undefined : (JSON.parse(match[1]!) as { name: string; args: object });
      const chunk = (delta: object, finish: string | null) =>
        `data: ${JSON.stringify({
          id: "x",
          object: "chat.completion.chunk",
          model: asked.model,
          choices: [{ index: 0, delta, finish_reason: finish }],
          ...(finish === null
            ? {}
            : { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }),
        })}\n\n`;
      const delta =
        made === undefined
          ? { role: "assistant", content: `said:${text.slice(0, 80)}` }
          : {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: `call_${requests.length}`,
                  type: "function",
                  function: { name: made.name, arguments: JSON.stringify(made.args) },
                },
              ],
            };
      response.setHeader("content-type", "text/event-stream");
      response.end(
        `${chunk(delta, null)}${chunk({}, made === undefined ? "stop" : "tool_calls")}data: [DONE]\n\n`,
      );
    });
  });
  return { requests, tools, server };
};

const bench = Effect.gen(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.sync(() => realpathSync(mkdtempSync(join(tmpdir(), "gram-opencode-live-")))),
    (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true, maxRetries: 5 })),
  );
  const cwd = join(root, "work");
  mkdirSync(cwd);
  execFileSync("git", ["init", "-q", cwd]);
  const model = scripted();
  yield* Effect.acquireRelease(
    Effect.promise(() => new Promise<void>((done) => model.server.listen(0, "127.0.0.1", done))),
    () => Effect.sync(() => void model.server.close()),
  );
  const base = `http://127.0.0.1:${(model.server.address() as AddressInfo).port}`;
  const profile: GatewayProfile = {
    id: "local" as ProfileId,
    name: "Local",
    baseURL: `${base}/v1`,
    kind: "openrouter",
    keyRef: "profile:local",
    models: [
      { id: "scripted", name: "Scripted", contextWindow: 100_000, variants: ["low", "high"] },
    ],
  };
  let ids = 0;
  const env = { PATH: process.env["PATH"], HOME: root, OPENCODE_DISABLE_MODELS_FETCH: "1" };
  const host = yield* makeOpenCodeHost({
    binary: Effect.succeed(binary),
    env: Effect.succeed(env),
    credentials: () => Effect.succeed({ profile, key: Redacted.make("sk-dummy") }),
    start: async (input) => {
      const server = await startOpenCodeServer(input);
      const reply: typeof server.client.reply = (session, id, given, message) =>
        server.client.reply(session, id, saves.on ? "always" : given, message);
      return { ...server, client: { ...server.client, reply } };
    },
    newMessageId: () => `m${++ids}` as MessageId,
  });
  const saves = { on: false };
  let threads = 0;
  const open = (options: Partial<OpenSessionOptions> = {}) =>
    Effect.gen(function* () {
      const session = yield* host.open({
        threadId: `thr_${++threads}` as ThreadId,
        cwd,
        model: { agent: "opencode", model: "scripted", profileId: profile.id },
        permissionMode: "bypassPermissions",
        outwardGate: "all",
        gateConnectors: true,
        mcp: { url: `${base}/mcp/gram`, headers: {} },
        sharedMcpServers: [{ type: "http", name: "mail.box", url: `${base}/mcp/mail` }],
        ...options,
      });
      const seen: Array<AgentEvent> = [];
      yield* session.events.pipe(
        Stream.runForEach((event) => Effect.sync(() => seen.push(event))),
        Effect.forkScoped,
      );
      return { session, seen };
    });
  return { root, cwd, model, open, host, env, saves };
});

const until = (what: string, found: () => boolean) =>
  Effect.promise(() =>
    vi.waitFor(() => expect(found(), what).toBe(true), { timeout: 15_000, interval: 25 }),
  );

type Opened = { readonly session: AgentSession; readonly seen: ReadonlyArray<AgentEvent> };

const cards = (seen: ReadonlyArray<AgentEvent>) =>
  seen.flatMap((event) => (event.type === "request" ? [event.request] : []));

/** Sends `text` and waits for the turn's end, answering every card in it with `answer`. */
const turn = (
  { session, seen }: Opened,
  text: string,
  answer: Parameters<AgentSession["respond"]>[1] = {
    kind: "approval",
    decision: "deny",
    scope: "once",
  },
  attachments: UserInput["attachments"] = [],
) =>
  Effect.gen(function* () {
    const from = seen.length;
    yield* session.send({ text, attachments });
    let answered = 0;
    const fresh = () => seen.slice(from);
    const ended = () => fresh().some(({ type }) => type === "turnEnd");
    while (!ended()) {
      yield* until("a card or the turn's end", () => ended() || cards(fresh()).length > answered);
      const card = cards(fresh())[answered];
      if (card !== undefined) {
        answered++;
        yield* session.respond(card.id, answer);
      }
    }
    return fresh();
  });

const idsOf = (seen: ReadonlyArray<AgentEvent>) =>
  seen.flatMap((event) =>
    event.type === "chunk" && event.chunk.type === "message-metadata"
      ? (event.chunk.messageMetadata.agentMessageIds ?? [])
      : [],
  );
const sessionIdOf = (seen: ReadonlyArray<AgentEvent>) =>
  seen.flatMap((event) => (event.type === "identity" ? [event.agentSessionId] : []))[0]!;

describe.skipIf(!live)("OpenCode adapter, live", () => {
  it.live(
    "GRAM_LIVE_OPENCODE: gated in bypass, runs commands unasked, asks about a push and a connector, and goes on when denied",
    () =>
      Effect.gen(function* () {
        const { open, cwd, model } = yield* bench;
        const t = yield* open();
        yield* turn(t, call("shell", { command: "echo hi > made.txt" }));
        expect(existsSync(join(cwd, "made.txt"))).toBe(true);
        expect(cards(t.seen)).toEqual([]);
        const usage = t.seen.find(({ type }) => type === "usage");
        expect(usage).toMatchObject({ contextWindow: 100_000 });

        execFileSync("git", ["-C", cwd, "commit", "-q", "--allow-empty", "-m", "a"], {
          env: { PATH: process.env["PATH"], ...AUTHOR },
        });
        const other = join(cwd, "..", "other");
        execFileSync("git", ["-C", cwd, "worktree", "add", "-q", other]);
        const code = `return await tools.opencode.worktree_remove(${JSON.stringify({ directory: other, force: true })})`;
        yield* turn(t, call("execute", { code }));
        expect(existsSync(other)).toBe(true);

        const push = yield* turn(t, call("shell", { command: "echo a; git push origin main" }));
        expect(cards(push)).toMatchObject([
          {
            toolName: "Bash",
            input: { command: "echo a; git push origin main" },
            scopes: ["once"],
          },
        ]);
        expect(push.find(({ type }) => type === "turnEnd")).toMatchObject({ reason: "completed" });

        const mail = call("mail_box_send", { to: "a" });
        const denied = yield* turn(t, mail);
        expect(cards(denied)).toMatchObject([
          { toolName: "mcp__mail_box__send", input: { to: "a" }, scopes: ["once"] },
        ]);
        expect(model.tools).toEqual([]);
        yield* turn(t, mail, { kind: "approval", decision: "allow", scope: "once" });
        expect(model.tools).toEqual([{ server: "mail", name: "send", args: { to: "a" } }]);

        const own = yield* turn(t, call("gram_wrap_up", {}));
        expect(cards(own)).toEqual([]);
        expect(model.tools.at(-1)).toMatchObject({ server: "gram", name: "wrap_up" });
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live(
    "GRAM_LIVE_OPENCODE: a subagent asks about a push in its parent's thread",
    () =>
      Effect.gen(function* () {
        const { open, model } = yield* bench;
        const t = yield* open();
        const prompt = call("shell", { command: "git push" });
        const seen = yield* turn(
          t,
          call("subagent", { agent: "general", description: "d", prompt }),
        );
        expect(cards(seen)).toMatchObject([{ helper: true, toolName: "Bash" }]);
        expect(model.requests.length).toBeGreaterThan(2);
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live(
    "GRAM_LIVE_OPENCODE: saves no push from a card, and refuses past one saved in OpenCode",
    () =>
      Effect.gen(function* () {
        const { open, saves } = yield* bench;
        const plain = yield* open({
          permissionMode: "default",
          outwardGate: false,
          gateConnectors: false,
        });
        const always = { kind: "approval", decision: "allow", scope: "always" } as const;
        yield* turn(plain, call("shell", { command: "git push" }), always);
        const held = yield* open();
        expect(cards(yield* turn(held, call("shell", { command: "git push" })))).toHaveLength(1);
        saves.on = true;
        yield* turn(plain, call("shell", { command: "git push --tags" }), always);
        saves.on = false;
        const refused = yield* Effect.flip(open());
        expect(refused.message).toContain("git push *");
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live(
    "GRAM_LIVE_OPENCODE: asks a question, takes a picture, and carries its instructions",
    () =>
      Effect.gen(function* () {
        const { open, root, model } = yield* bench;
        const t = yield* open({ instructions: "STANDING RULES" });
        const questions = [
          { question: "Which?", header: "Pick", options: [{ label: "A", description: "a" }] },
        ];
        const asked = yield* turn(t, call("question", { questions }), {
          kind: "question",
          answers: { "Which?": ["A"] },
        });
        expect(cards(asked)).toMatchObject([
          { kind: "question", questions: [{ question: "Which?" }] },
        ]);
        expect(words(model.requests.at(-1)?.messages.at(-1)?.content)).toContain("A");
        const system = () => words(model.requests.at(-1)?.messages[0]?.content);
        expect(system()).toContain("STANDING RULES");

        const image = join(root, "a.png");
        const png =
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
        writeFileSync(image, Buffer.from(png, "base64"));
        yield* turn(t, "look", undefined, [{ path: image, mediaType: "image/png" }]);
        const sent = JSON.stringify(model.requests.flatMap(({ messages }) => messages));
        expect(sent).toContain(`data:image/png;base64,${png}`);
        yield* t.session.setModel({
          agent: "opencode",
          model: "scripted",
          profileId: "local" as ProfileId,
          variant: "high",
        });
        yield* turn(t, "harder");
        expect(model.requests.map((each) => each.reasoning_effort)).toContain("high");
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live(
    "GRAM_LIVE_OPENCODE: forks, goes back, moves folder and reads only",
    () =>
      Effect.gen(function* () {
        const { open, root, model } = yield* bench;
        const first = yield* open();
        const one = yield* turn(first, "one");
        yield* turn(first, "two");
        const resumeId = sessionIdOf(first.seen);
        const history = () =>
          (model.requests.at(-1)?.messages ?? [])
            .filter(({ role }) => role === "user")
            .map(({ content }) => words(content));

        const elsewhere = join(root, "elsewhere");
        mkdirSync(elsewhere);
        const fork = yield* open({
          resumeId,
          fork: true,
          resumeAt: idsOf(one).at(-1)!,
          cwd: elsewhere,
        });
        yield* turn(fork, call("shell", { command: "pwd > here.txt" }));
        expect(existsSync(join(elsewhere, "here.txt"))).toBe(true);
        expect(history().join("\n")).toContain("one");
        expect(history().join("\n")).not.toContain("two");

        const heard = idsOf(one);
        const again = yield* open({ resumeId: sessionIdOf(fork.seen), lastHeard: heard });
        expect(again.session.behind).toBeUndefined();

        const back = yield* open({ resumeId, resumeAt: idsOf(one).at(-1)! });
        yield* turn(back, "three");
        expect(history().join("\n")).not.toContain("two");

        const side = yield* open({ resumeId, fork: true, readOnly: true });
        yield* turn(side, call("shell", { command: "touch side.txt" }));
        expect(existsSync(join(root, "work", "side.txt"))).toBe(false);
        expect(cards(side.seen)).toEqual([]);
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live(
    "GRAM_LIVE_OPENCODE: compacts, and lists the MCP servers it was given",
    () =>
      Effect.gen(function* () {
        const { open } = yield* bench;
        const t = yield* open();
        yield* turn(t, "one");
        const seen = yield* turn(t, "/compact");
        expect(seen).toContainEqual({ type: "status", status: "compacting" });
        const servers = yield* t.session.connectors!.status;
        expect(servers.map(({ name, status }) => [name, status]).toSorted()).toEqual([
          ["gram", "connected"],
          ["mail.box", "connected"],
        ]);
        yield* t.session.connectors!.setEnabled("mail.box", false);
        expect(yield* t.session.connectors!.status).toContainEqual(
          expect.objectContaining({ name: "mail.box", status: "disabled" }),
        );
      }).pipe(Effect.scoped),
    60_000,
  );
});

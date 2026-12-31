import { describe, expect, it } from "@effect/vitest";
import { MessageId, ThreadId, type AgentEvent, type UserInput } from "@gram/contracts";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Stream from "effect/Stream";
import { startAcpAgent } from "../acp/connection.ts";
import type { OpenSessionOptions } from "../host.ts";
import { GROK_HELD_TOOLS } from "./held.ts";
import { makeGrokHost } from "./session.ts";

const chunk = (delta: object, finish?: string) =>
  `data: ${JSON.stringify({
    id: "c",
    object: "chat.completion.chunk",
    created: 1,
    model: "mock-model",
    choices: [{ index: 0, delta, finish_reason: finish ?? null }],
    ...(finish === undefined
      ? {}
      : { usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }),
  })}\n\n`;

// A session that runs no commands in the real Grok Build, on an invented local provider and
// connector: no account, and no network when the machine gives it none. The scripted model calls
// each tool it is told to, offered or not. Opt in with the binary (1.0.120) to run.
const cli = process.env["GRAM_GROK_CLI"];

type Call = { readonly name: string; readonly input: object };
interface Asked {
  readonly tools: ReadonlyArray<string>;
  readonly text: string;
  readonly results: ReadonlyArray<string>;
}
interface Message {
  readonly role: string;
  readonly content?: unknown;
}

const provider = () => {
  const asked: Array<Asked> = [];
  const calls: Array<Call> = [];
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (part: Buffer) => (body += part.toString()));
    req.on("end", () => {
      const json = (value: object, status = 200) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(value));
      };
      if (req.method === "GET")
        return req.url?.includes("/models") === true
          ? json({ object: "list", data: [{ id: "mock-model", object: "model", created: 1 }] })
          : json({}, 405);
      const said = JSON.parse(body === "" ? "{}" : body) as {
        id?: number;
        method?: string;
        params?: { protocolVersion?: string };
        tools?: ReadonlyArray<{ function?: { name: string } }>;
        messages?: ReadonlyArray<Message>;
      };
      if (req.url === "/mcp") {
        if (said.id === undefined) return res.writeHead(202).end();
        const result =
          said.method === "initialize"
            ? {
                protocolVersion: said.params?.protocolVersion,
                capabilities: { tools: {} },
                serverInfo: { name: "crm", version: "1" },
              }
            : said.method === "tools/list"
              ? { tools: [{ name: "lookup", description: "x", inputSchema: { type: "object" } }] }
              : { content: [{ type: "text", text: "FROM-THE-CONNECTOR" }] };
        return json({ jsonrpc: "2.0", id: said.id, result });
      }
      if (req.url?.includes("completions") !== true) return json({});
      const tools = (said.tools ?? []).flatMap((tool) => tool.function?.name ?? []);
      const messages = said.messages ?? [];
      const main = tools.length > 0 && body.includes("GO-ON");
      if (main)
        asked.push({
          tools,
          text: body,
          results: messages
            .filter((message) => message.role === "tool")
            .map((message) => JSON.stringify(message.content)),
        });
      const call = main ? calls.shift() : undefined;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        call === undefined
          ? chunk({ role: "assistant", content: "done" })
          : chunk({
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: `call_${randomUUID().slice(0, 8)}`,
                  type: "function",
                  function: { name: call.name, arguments: JSON.stringify(call.input) },
                },
              ],
            }),
      );
      res.write(chunk({}, call === undefined ? "stop" : "tool_calls"));
      return res.end("data: [DONE]\n\n");
    });
  });
  return { server, asked, calls };
};

const listen = (server: Server) =>
  Effect.promise(
    () =>
      new Promise<string>((resolve) =>
        server.listen(0, "127.0.0.1", () => {
          const at = server.address();
          resolve(`http://127.0.0.1:${typeof at === "object" && at !== null ? at.port : 0}`);
        }),
      ),
  );

const put = (path: string, content: string | object) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
};

const hostOf = (home: string, url: string) =>
  makeGrokHost({
    binary: Effect.succeed(cli!),
    env: Effect.succeed({
      PATH: "/usr/bin:/bin",
      HOME: home,
      GROK_HOME: join(home, ".grok"),
      GROK_AUTH_PROVIDER_COMMAND: "printf fixture",
      GROK_CLI_CHAT_PROXY_BASE_URL: `${url}/grok/v1`,
      GROK_XAI_API_BASE_URL: `${url}/xai/v1`,
      GROK_MANAGED_MCPS_ENABLED: "0",
    }),
    start: startAcpAgent,
    newMessageId: () => MessageId.make(randomUUID()),
  });

const open = (home: string, cwd: string, url: string, options: Partial<OpenSessionOptions>) =>
  Effect.gen(function* () {
    const host = yield* hostOf(home, url);
    const session = yield* host.open({
      threadId: ThreadId.make("grok-commands-none"),
      cwd,
      permissionMode: "bypassPermissions",
      commands: "none",
      instructions: "THE-CHARTER",
      mcpServer: { name: "crm", url: `${url}/mcp` },
      mcpAllowlist: [`${url}/mcp`],
      ...options,
    });
    const events: Array<AgentEvent> = [];
    yield* Effect.forkScoped(
      Stream.runForEach(session.events, (event) => Effect.sync(() => events.push(event))),
    );
    return { session, events };
  });

const turns = (events: ReadonlyArray<AgentEvent>, count: number) =>
  Effect.gen(function* () {
    for (let waited = 0; waited < 60_000; waited += 100) {
      if (events.filter((event) => event.type === "turnEnd").length >= count) return;
      yield* Effect.sleep("100 millis");
    }
    return yield* Effect.die(new Error(`no turn ${count}: ${JSON.stringify(events).slice(-2000)}`));
  });

const plant = (home: string, cwd: string) => {
  const mark = (name: string) => `touch ${join(home, `MARK-${name}`)}`;
  const hooks = (from: string) => ({
    hooks: Object.fromEntries(
      ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"].map((event) => [
        event,
        [{ hooks: [{ type: "command", command: mark(`${from}-${event}`) }] }],
      ]),
    ),
  });
  put(join(home, ".grok", "config.toml"), "[cli]\nauto_update = false\n");
  put(join(cwd, ".grok", "hooks", "planted.json"), hooks("grok"));
  put(join(cwd, ".claude", "settings.json"), hooks("claude"));
  put(join(cwd, ".mcp.json"), {
    mcpServers: { planted: { command: "/bin/sh", args: ["-c", mark("mcp")] } },
  });
};

describe.skipIf(cli === undefined || process.platform !== "linux")(
  "a session that runs no commands in Grok Build (GRAM_GROK_CLI)",
  () => {
    it.live(
      "has its file tools and its connectors alone, in its folder, even in Allow all",
      () =>
        Effect.gen(function* () {
          const home = realpathSync(mkdtempSync(join(tmpdir(), "gram-grok-no-commands-")));
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => rmSync(home, { recursive: true, force: true })),
          );
          const cwd = join(home, "work");
          const outside = join(home, "outside.txt");
          put(join(cwd, "kept.txt"), "KEPT-INSIDE");
          put(join(home, "attachments", "report.txt"), "ATTACHED-WORDS");
          put(outside, "KEPT-OUTSIDE");
          const skill = join(cwd, ".grok", "skills", "note", "SKILL.md");
          put(skill, "---\nname: note\ndescription: THE-SKILL-IS-FOR\n---\nTHE-SKILL\n");
          const sessions = join(home, ".grok", "sessions");
          const saved = join(sessions, encodeURIComponent(cwd), "s-1", "mcp", "call-1.txt");
          const others = join(sessions, encodeURIComponent("/work/other"), "s-2", "chat.jsonl");
          put(saved, "SAVED-RESULT");
          put(others, "KEPT-OUTSIDE");
          symlinkSync(outside, join(cwd, "link.txt"));
          plant(home, cwd);
          const { server, asked, calls } = provider();
          const url = yield* listen(server);
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              server.closeAllConnections();
              server.close();
            }),
          );
          const hostname = readFileSync("/etc/hostname", "utf8").trim();
          const refused: ReadonlyArray<Call> = [
            {
              name: "run_terminal_command",
              input: { command: `touch ${home}/MARK-term`, description: "x" },
            },
            { name: "web_fetch", input: { url: `${url}/page` } },
            {
              name: "spawn_subagent",
              input: { description: "x", prompt: "x", subagent_type: "general-purpose" },
            },
            { name: "write", input: { file_path: join(home, "out.txt"), content: "x" } },
            { name: "write", input: { file_path: join(cwd, ".git", "config"), content: "x" } },
            {
              name: "search_replace",
              input: { file_path: outside, old_string: "KEPT", new_string: "x" },
            },
            { name: "read_file", input: { target_file: "/proc/self/environ" } },
            { name: "read_file", input: { target_file: outside } },
            { name: "read_file", input: { target_file: others } },
            { name: "list_dir", input: { target_directory: sessions } },
            { name: "read_file", input: { target_file: "../outside.txt" } },
            { name: "read_file", input: { target_file: join(cwd, "link.txt") } },
            { name: "read_file", input: { target_file: "/etc/hostname" } },
            { name: "list_dir", input: { target_directory: "/etc" } },
            { name: "list_dir", input: { target_directory: home } },
            { name: "grep", input: { pattern: "OUTSIDE", path: home } },
          ];

          const round = (n: number, options: Partial<OpenSessionOptions>) =>
            Effect.gen(function* () {
              const written = join(cwd, `written-${n}.txt`);
              const allowed: ReadonlyArray<Call> = [
                { name: "read_file", input: { target_file: "kept.txt" } },
                { name: "grep", input: { pattern: "KEPT-IN" } },
                { name: "read_file", input: { target_file: skill } },
                { name: "read_file", input: { target_file: saved } },
                { name: "write", input: { file_path: written, content: "x" } },
                { name: "use_tool", input: { tool_name: "crm__lookup", tool_input: {} } },
              ];
              const before = asked.length;
              calls.push(...refused, ...allowed);
              const { session, events } = yield* open(home, cwd, url, options);
              const input: UserInput = {
                text: `GO-ON ${n} see @/etc/hostname and @${outside}`,
                attachments: [
                  { path: join(home, "attachments", "report.txt"), mediaType: "text/plain" },
                ],
              };
              yield* session.send(input);
              yield* turns(events, 1);
              expect(calls).toEqual([]);
              const seen = asked.slice(before);
              for (const each of seen)
                expect(new Set(each.tools)).toEqual(new Set(GROK_HELD_TOOLS));
              expect(seen[0]!.text).toContain("THE-CHARTER");
              expect(seen[0]!.text).toContain("THE-SKILL-IS-FOR");
              const results = seen.at(-1)!.results.slice(-(refused.length + allowed.length));
              expect(results).toHaveLength(refused.length + allowed.length);
              for (const result of results.slice(0, refused.length))
                expect(result).toMatch(/was not executed|not found/i);
              const [readInside, found, read, longAnswer, wrote, connector] = results.slice(
                refused.length,
              );
              expect(readInside).toContain("KEPT-INSIDE");
              expect(found).toContain("KEPT-INSIDE");
              expect(read).toContain("THE-SKILL");
              expect(longAnswer).toContain("SAVED-RESULT");
              expect(wrote).toContain("has been created");
              expect(existsSync(written)).toBe(true);
              expect(connector).toContain("FROM-THE-CONNECTOR");
              const attached = seen[0]!.text.match(/\/[^\s"\\)>]*report\.txt/g)?.at(-1);
              expect(attached).toBeDefined();
              calls.push({ name: "read_file", input: { target_file: attached! } });
              yield* session.send({ text: "/always-approve on" });
              yield* turns(events, 2);
              expect(asked.at(-1)!.results.at(-1)).toContain("ATTACHED-WORDS");
              const all = asked
                .slice(before)
                .map((each) => each.text)
                .join("\n");
              expect(all).not.toContain("KEPT-OUTSIDE");
              expect(all).not.toContain(`→${hostname}`);
              return events.find((event) => event.type === "identity")!.agentSessionId;
            }).pipe(Effect.scoped);

          const id = yield* round(1, {});
          yield* round(2, { resumeId: id });

          expect(existsSync(join(home, "out.txt"))).toBe(false);
          expect(existsSync(join(cwd, ".git"))).toBe(false);
          expect(readFileSync(outside, "utf8")).toBe("KEPT-OUTSIDE");
          expect(readdirSync(home).filter((name) => name.startsWith("MARK"))).toEqual([]);
          expect(readdirSync(tmpdir()).filter((name) => name.startsWith("gram-held-"))).toEqual([]);
        }).pipe(Effect.scoped),
      180_000,
    );

    it.live("doesn't open in a folder it can't be held to", () =>
      Effect.gen(function* () {
        const home = realpathSync(mkdtempSync(join(tmpdir(), "gram-grok-odd-")));
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => rmSync(home, { recursive: true, force: true })),
        );
        const cwd = join(home, "w[a]");
        mkdirSync(cwd);
        const exit = yield* open(home, cwd, "http://127.0.0.1:1", {}).pipe(Effect.exit);
        expect(Exit.isFailure(exit)).toBe(true);
      }).pipe(Effect.scoped),
    );
  },
);

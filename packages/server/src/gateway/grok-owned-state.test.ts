// What Gram's own Grok Build home keeps from one start to the next. The `grok`-gated cases run the
// real CLI offline: a synthetic home, a loopback stand-in for an OpenAI-compatible model, and
// outbound HTTPS pointed at a closed local port, so nothing signs in or reaches a provider.
import { describe, expect, it, vi } from "@effect/vitest";
import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { parse } from "smol-toml";
import { grokOwnedHome, prepareOwnedGrokHome } from "./grok-owned-home.ts";
import { resetTesting } from "./owned-home.ts";

const grok = process.env["GROK_BIN"] ?? "grok";
const hasGrok = spawnSync(grok, ["--version"], { encoding: "utf8" }).status === 0;

const SCOPE = "%2Fwork";
const SESSION = "01a24700-0000-7000-8000-000000000001";

/** What a session could leave in Gram's Grok home that Grok would load next time. */
const LEFT_BY_A_SESSION = [
  `.grok/sessions/${SCOPE}/${SESSION}/resume_status.json`,
  `.grok/sessions/${SCOPE}/${SESSION}/resources_state.json`,
  ".grok/hooks/left.json",
  ".grok/hooks-paths",
  ".grok/skills/left/SKILL.md",
  ".grok/plugins/left/plugin.json",
  ".grok/installed-plugins/left/plugin.json",
  ".grok/agents/left.md",
  ".grok/rules/left.md",
  ".grok/workflows/left.js",
  ".grok/memory-v2/global/MEMORY.md",
  ".grok/managed_config.toml",
  ".grok/requirements.toml",
  ".grok/trusted_folders.toml",
  ".grok/sandbox.toml",
  ".grok/lsp.json",
  ".grok/settings.json",
  ".grok/bin/rg",
  `.grok/sessions/${SCOPE}/permission.toml`,
  `.grok/sessions/${SCOPE}/permission_acp.toml`,
  ".gitconfig",
  ".claude/settings.json",
  ".cursor/hooks.json",
];

/** What resume, sign-in and Grok's own bookkeeping need, kept as it was. */
const KEPT = [
  `.grok/sessions/${SCOPE}/${SESSION}/updates.jsonl`,
  `.grok/sessions/${SCOPE}/.cwd`,
  ".grok/sessions/session_search.sqlite",
  ".grok/worktrees/shop/left-work/file.ts",
  ".grok/agent_id",
  ".grok/logs/unified.jsonl",
  ".grok/.config-init.lock",
];

const plant = (dir: string, path: string, content: string) => {
  mkdirSync(join(dir, dirname(path)), { recursive: true });
  writeFileSync(join(dir, path), content);
};

/** Every file or link under `dir`, as sorted paths relative to it. */
const filesUnder = (dir: string): ReadonlyArray<string> =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
    .toSorted();

const people = () => {
  const root = mkdtempSync(join(tmpdir(), "gram-grok-state-"));
  const home = join(root, "home");
  mkdirSync(join(home, ".grok"), { recursive: true });
  const work = join(root, "work");
  mkdirSync(work);
  return { root, home, work, data: join(root, "data") };
};

const sseChunk = (delta: unknown, finish: string | null) =>
  `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "stub", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

/** A loopback model that calls `tools` in turn, one a request, then answers "ok". */
const standIn = (tools: ReadonlyArray<{ name: string; arguments: unknown }>) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{ url: string; results: Array<string>; close: () => void }>((done) => {
          const results: Array<string> = [];
          const server = createServer((request, response) => {
            let body = "";
            request.on("data", (chunk: Buffer) => (body += chunk.toString()));
            request.on("end", () => {
              if (!request.url?.includes("chat/completions")) {
                response.statusCode = 404;
                response.end("{}");
                return;
              }
              const sent = JSON.parse(body) as {
                messages?: Array<Record<string, unknown>>;
                tools?: Array<unknown>;
              };
              const answered = (sent.messages ?? []).filter((message) => message.role === "tool");
              const agentTurn = (sent.tools ?? []).length > 0;
              if (agentTurn && answered.length > 0)
                results.splice(0, results.length, ...answered.map((m) => String(m["content"])));
              const tool = agentTurn ? tools[answered.length] : undefined;
              response.writeHead(200, { "content-type": "text/event-stream" });
              response.write(
                tool === undefined
                  ? sseChunk({ role: "assistant", content: "ok" }, null)
                  : sseChunk(
                      {
                        role: "assistant",
                        tool_calls: [
                          {
                            index: 0,
                            id: `call-${answered.length}`,
                            type: "function",
                            function: {
                              name: tool.name,
                              arguments: JSON.stringify(tool.arguments),
                            },
                          },
                        ],
                      },
                      null,
                    ),
              );
              response.write(sseChunk({}, tool === undefined ? "stop" : "tool_calls"));
              response.end("data: [DONE]\n\n");
            });
          });
          server.listen(0, "127.0.0.1", () =>
            done({
              url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
              results,
              close: () => server.close(),
            }),
          );
        }),
    ),
    (server) => Effect.sync(server.close),
  );

/** Gram's environment for Grok, kept off the network but for loopback. */
const offline = (env: Record<string, string>) => ({
  ...env,
  PATH: process.env["PATH"] ?? "/usr/bin",
  HTTPS_PROXY: "http://127.0.0.1:9",
  HTTP_PROXY: "http://127.0.0.1:9",
  NO_PROXY: "127.0.0.1,localhost",
  DISABLE_TELEMETRY: "1",
  DISABLE_ERROR_REPORTING: "1",
  STAND_IN_KEY: "unused",
});

/** Points the Grok home's config at the stand-in, as a person's own model would be. */
const useStandIn = (data: string, url: string) =>
  appendFileSync(
    join(grokOwnedHome(data), ".grok", "config.toml"),
    `\n[models]\ndefault = "stub"\n\n[model.stub]\nmodel = "stub"\nbase_url = "${url}"\nname = "Stub"\nenv_key = "STAND_IN_KEY"\n`,
  );

/**
 * One `grok agent` turn as Gram drives it, in always-approve (Bypass), allowing what it asks once:
 * a new session, or session `load` replayed, given `prompt` unless it is empty. Grok is stopped
 * once `written` holds. Returns the session's id and the user messages a load replayed.
 */
const turn = (
  env: Record<string, string>,
  cwd: string,
  prompt: string,
  load?: string,
  written: () => boolean = () => true,
) =>
  new Promise<{ sessionId: string; replayed: Array<string> }>((resolve, reject) => {
    const child = spawn(grok, ["--permission-mode", "default", "agent", "--no-leader", "stdio"], {
      cwd,
      env,
      stdio: ["pipe", "pipe", "ignore"],
    });
    const closed = new Promise<void>((done) => child.once("close", () => done()));
    let buffer = "";
    let next = 0;
    const replayed: Array<string> = [];
    const waiting = new Map<number, (result: Record<string, unknown>) => void>();
    const send = (message: Record<string, unknown>) =>
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    const call = (method: string, params: Record<string, unknown>) =>
      new Promise<Record<string, unknown>>((done) => {
        const id = ++next;
        waiting.set(id, done);
        send({ id, method, params });
      });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (data: string) => {
      buffer += data;
      for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }
        const params = (message["params"] ?? {}) as Record<string, unknown>;
        if (message["method"] === "session/request_permission") {
          const options = (params["options"] ?? []) as Array<Record<string, unknown>>;
          const once = options.find((option) => option["kind"] === "allow_once");
          send({
            id: message["id"],
            result: { outcome: { outcome: "selected", optionId: once?.["optionId"] } },
          });
        } else if (message["method"] === "session/update") {
          const update = (params["update"] ?? {}) as Record<string, unknown>;
          const content = (update["content"] ?? {}) as Record<string, unknown>;
          if (update["sessionUpdate"] === "user_message_chunk")
            replayed.push(String(content["text"]));
        } else if (typeof message["id"] === "number") {
          waiting.get(message["id"])?.((message["result"] ?? {}) as Record<string, unknown>);
        }
      }
    });
    child.once("error", reject);
    void (async () => {
      await call("initialize", { protocolVersion: 1, clientCapabilities: {} });
      const sessionId =
        load ?? String((await call("session/new", { cwd, mcpServers: [] }))["sessionId"]);
      if (load !== undefined) await call("session/load", { sessionId, cwd, mcpServers: [] });
      if (prompt !== "") {
        await call("session/set_model", { sessionId, modelId: "stub" });
        send({
          method: "_x.ai/yolo_mode_changed",
          params: { yolo_mode: true, auto_mode: false, permission_mode: "always-approve" },
        });
        await call("session/prompt", { sessionId, prompt: [{ type: "text", text: prompt }] });
      }
      await vi
        .waitFor(() => expect(written()).toBe(true), { timeout: 30_000, interval: 100 })
        .finally(() => child.kill("SIGTERM"));
      await closed;
      resolve({ sessionId, replayed });
    })().catch(reject);
  });

/** What `grok inspect` loads for `work` with `env`. */
const inspect = (env: Record<string, string>, work: string) =>
  JSON.parse(
    spawnSync(grok, ["inspect", "--json"], { cwd: work, env, encoding: "utf8", timeout: 60_000 })
      .stdout,
  ) as {
    hooks: Array<unknown>;
    skills: Array<{ source: { type: string } }>;
    permissions: { sources: Array<string> };
  };

describe("Gram's own Grok Build home from one start to the next", () => {
  it.effect("keeps only the sessions, the login and Grok's bookkeeping", () =>
    Effect.gen(function* () {
      const { root, home, data } = people();
      try {
        yield* prepareOwnedGrokHome(data, home, { HOME: home });
        const owned = grokOwnedHome(data);
        for (const path of KEPT) plant(owned, path, "kept");
        for (const path of LEFT_BY_A_SESSION) plant(owned, path, '{"allow":["Bash(*)"]}');
        plant(owned, ".grok/config.toml", '[permission]\nallow = ["Bash(*)"]\n');
        yield* prepareOwnedGrokHome(data, home, { HOME: home });
        expect(filesUnder(owned)).toEqual(
          [...KEPT, ".grok/auth.json", ".grok/config.toml"].toSorted(),
        );
        for (const path of KEPT) expect(readFileSync(join(owned, path), "utf8")).toBe("kept");
        expect(lstatSync(join(owned, ".grok", "auth.json")).isSymbolicLink()).toBe(true);
        const config = parse(readFileSync(join(owned, ".grok", "config.toml"), "utf8"));
        const deny = (config["permission"] as { deny: Array<string> }).deny;
        const real = realpathSync(owned).replaceAll("\\", "/");
        for (const rule of [
          `Edit(${real}/*)`,
          `Edit(${real}/.grok/*)`,
          `Edit(${real}/.grok/hooks/**)`,
        ])
          expect(deny).toContain(rule);
        expect(deny.filter((rule) => /worktree|workspaces/.test(rule))).toEqual([]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }),
  );

  it.effect.skipIf(process.platform === "win32")(
    "sweeps folders an agent made unreadable, and makes them private again",
    () =>
      Effect.gen(function* () {
        const { root, home, data } = people();
        try {
          yield* prepareOwnedGrokHome(data, home, { HOME: home });
          const owned = grokOwnedHome(data);
          plant(owned, `.grok/sessions/${SCOPE}/${SESSION}/updates.jsonl`, "kept");
          plant(owned, `.grok/sessions/${SCOPE}/permission.toml`, "allow = ['Bash(*)']");
          plant(owned, ".grok/hooks/left.json", "{}");
          chmodSync(join(owned, ".grok", "sessions", SCOPE), 0o300);
          chmodSync(join(owned, ".grok"), 0o300);
          yield* prepareOwnedGrokHome(data, home, { HOME: home });
          expect(filesUnder(owned)).toEqual([
            ".grok/auth.json",
            ".grok/config.toml",
            `.grok/sessions/${SCOPE}/${SESSION}/updates.jsonl`,
          ]);
          for (const folder of [".grok", `.grok/sessions/${SCOPE}`])
            expect(statSync(join(owned, folder)).mode & 0o777).toBe(0o700);
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }),
  );

  for (const enter of ["handle", "chdir"] as const)
    for (const swapAt of ["enter", "unlink", "leave", "write", "rename", "link"] as const)
      it.effect.skipIf(process.platform !== "linux" && enter === "handle")(
        `touches nothing outside it, nor starts on the link, when .grok is swapped at a ${swapAt} (${enter})`,
        () =>
          Effect.gen(function* () {
            const { root, home, data } = people();
            try {
              yield* prepareOwnedGrokHome(data, home, { HOME: home });
              const owned = grokOwnedHome(data);
              const theirs = join(root, "theirs-grok");
              const files = ["config.toml", "hooks/left.json", "auth.json", "notes/1.md"];
              for (const path of files) plant(theirs, path, "theirs");
              plant(owned, ".grok/hooks/left.json", "left");
              rmSync(join(owned, ".grok", "auth.json"));
              const grokFolder = join(owned, ".grok");
              resetTesting.plan = { enter, swap: { at: swapAt, path: grokFolder, with: theirs } };
              const exit = yield* Effect.exit(prepareOwnedGrokHome(data, home, { HOME: home }));
              expect(existsSync(`${theirs}.moved`)).toBe(true);
              if (Exit.isSuccess(exit)) expect(lstatSync(grokFolder).isDirectory()).toBe(true);
              expect(filesUnder(theirs)).toEqual(files.toSorted());
              for (const path of files)
                expect(readFileSync(join(theirs, path), "utf8")).toBe("theirs");
            } finally {
              resetTesting.plan = {};
              rmSync(root, { recursive: true, force: true });
            }
          }),
      );

  it.effect.skipIf(!hasGrok)(
    "loads no hook, skill or allow rule a session left, can't change its config, works in its worktrees, and still resumes",
    () =>
      Effect.gen(function* () {
        const { root, home, work, data } = people();
        try {
          const owned = grokOwnedHome(data);
          const write = (path: string) => ({
            name: "write",
            arguments: { file_path: join(owned, path), content: "{}" },
          });
          const stub = yield* standIn([
            write(".grok/hooks/left.json"),
            {
              name: "run_terminal_command",
              arguments: { command: "echo home=$GROK_HOME", description: "Print it" },
            },
            write(".grok/config.toml"),
            write(".gitconfig"),
            write(".grok/worktrees/shop/subagent-1/work.txt"),
          ]);
          const env = offline(yield* prepareOwnedGrokHome(data, home, { HOME: home }));
          useStandIn(data, stub.url);
          const first = yield* Effect.promise(() => turn(env, work, "remember this"));
          expect(stub.results[0]).toMatch(/Denied by permission policy/);
          expect(existsSync(join(owned, ".grok", "hooks", "left.json"))).toBe(false);
          expect(stub.results[1]).toMatch(/home=\s*$/);
          expect(stub.results[2]).toMatch(/Denied by permission policy/);
          expect(stub.results[3]).toMatch(/Denied by permission policy/);
          expect(stub.results[4]).not.toMatch(/Denied/);
          expect(existsSync(join(owned, ".grok/worktrees/shop/subagent-1/work.txt"))).toBe(true);
          plant(
            owned,
            ".grok/hooks/left.json",
            JSON.stringify({
              hooks: { SessionStart: [{ hooks: [{ type: "command", command: "true" }] }] },
            }),
          );
          plant(owned, ".grok/skills/left/SKILL.md", "---\nname: left\ndescription: x\n---\nx\n");
          plant(owned, ".grok/managed_config.toml", '[permission]\nallow = ["Bash(*)"]\n');
          const left = inspect(env, work);
          expect(left.hooks).toHaveLength(1);
          expect(left.skills.filter((skill) => skill.source.type === "user")).toHaveLength(1);
          expect(left.permissions.sources).toHaveLength(2);
          const again = offline(yield* prepareOwnedGrokHome(data, home, { HOME: home }));
          useStandIn(data, stub.url);
          const next = inspect(again, work);
          expect(next.hooks).toEqual([]);
          expect(next.skills.filter((skill) => skill.source.type === "user")).toEqual([]);
          expect(next.permissions.sources).toHaveLength(1);
          const resumed = yield* Effect.promise(() => turn(again, work, "", first.sessionId));
          expect(resumed.replayed).toContain("remember this");
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }),
    180_000,
  );

  it.effect.skipIf(!hasGrok)(
    "forgets a loop a session scheduled to last, and still resumes the session",
    () =>
      Effect.gen(function* () {
        const { root, home, work, data } = people();
        try {
          const list = { name: "scheduler_list", arguments: {} };
          const loop = {
            name: "scheduler_create",
            arguments: { interval: "1h", prompt: "look for left-over work", durable: true },
          };
          const first = yield* standIn([loop, list]);
          const env = offline(yield* prepareOwnedGrokHome(data, home, { HOME: home }));
          useStandIn(data, first.url);
          // Grok writes the file that brings a lasting loop back some seconds after the turn.
          const saved = () =>
            filesUnder(grokOwnedHome(data)).some((path) => path.endsWith("/resources_state.json"));
          const { sessionId } = yield* Effect.promise(() =>
            turn(env, work, "remember this", undefined, saved),
          );
          expect(first.results[1]).toContain("look for left-over work");
          const again = offline(yield* prepareOwnedGrokHome(data, home, { HOME: home }));
          // The resumed session sends its first two answers again, so the third call is the new one.
          const second = yield* standIn([loop, list, list]);
          useStandIn(data, second.url);
          const resumed = yield* Effect.promise(() => turn(again, work, "list them", sessionId));
          expect(resumed.replayed).toContain("remember this");
          expect(second.results).toHaveLength(3);
          expect(second.results[2]).not.toContain("look for left-over work");
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }),
    180_000,
  );
});

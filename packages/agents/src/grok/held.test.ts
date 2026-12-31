import { MessageId, ThreadId, type PermissionMode } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AcpConnection, AcpHandlers, StartAcpAgent } from "../acp/connection.ts";
import { GROK_HELD_TOOLS, heldToolsProblem, holdGrok, outsideOf } from "./held.ts";
import { makeGrokHost } from "./session.ts";

describe("the tools Grok Build says a held session has", () => {
  it("are its file tools and its servers' alone, or the session can't be held", () => {
    expect(heldToolsProblem(GROK_HELD_TOOLS, [])).toBeUndefined();
    expect(heldToolsProblem([...GROK_HELD_TOOLS, "crm__lookup"], ["crm"])).toBeUndefined();
    for (const tools of [
      undefined,
      [],
      [...GROK_HELD_TOOLS, "run_terminal_command"],
      [...GROK_HELD_TOOLS, "other__lookup"],
      [{ title: "x" }],
    ])
      expect(heldToolsProblem(tools, ["crm"])).toBeDefined();
  });
});

const matching = (path: string, roots: ReadonlyArray<string>) =>
  outsideOf(roots).some((pattern) => {
    const source = pattern
      .replace(/^\/\./, "")
      .replace(/[.+()|^$]/g, String.raw`\$&`)
      .replace(/\[!/g, "[^")
      .replace(/\*\*/g, "\u0000")
      .replace(/\*/g, "[^/]*")
      .replace(/\?/g, "[^/]")
      .replaceAll("\u0000", ".*");
    return new RegExp(`^${source}$`).test(path);
  });

describe("the paths outside a held session's folders", () => {
  const roots = ["/home/t1/work", "/tmp/gram-t1", "/home/t1/.grok/sessions"];

  it("are every other name on the way, those made later included", () => {
    for (const path of [
      "/",
      "/etc/hostname",
      "/home",
      "/home/t2/work/x",
      "/home/t1",
      "/home/t1/wor",
      "/home/t1/work2/x",
      "/home/t1/.grok/auth.json",
      "/tmp/gram-t10/x",
      "/tm",
    ])
      expect(matching(path, roots), path).toBe(true);
    for (const path of [
      "/home/t1/work",
      "/home/t1/work/a/b",
      "/tmp/gram-t1/x",
      "/home/t1/.grok/sessions/a",
    ])
      expect(matching(path, roots), path).toBe(false);
  });

  it("can't be told for a folder whose name reads as a pattern", () => {
    for (const root of ["/home/w[a]", "/home/a*", "/home/a,b", "/home/a(b)"])
      expect(() => outsideOf([root])).toThrow();
  });
});

const agent = (tools: ReadonlyArray<string>) => {
  const started: Array<StartAcpAgent> = [];
  const notes: Array<Record<string, unknown>> = [];
  let profile = "";
  let stopped = 0;
  let handlers: AcpHandlers | undefined;
  const announce = (offered: ReadonlyArray<string>) =>
    handlers?.notification("session/update", {
      sessionId: "s",
      update: {
        sessionUpdate: "available_commands_update",
        availableCommands: [{ name: "compact" }, { name: "always-approve" }],
        _meta: { tools: offered },
      },
    });
  const start = (input: StartAcpAgent): AcpConnection => {
    started.push(input);
    handlers = input.handlers;
    profile = readFileSync(input.args[input.args.indexOf("--agent-profile") + 1]!, "utf8");
    return {
      request: async (method: string) => {
        if (method === "session/new") {
          announce(tools);
          return { sessionId: "s", models: { currentModelId: "m" } };
        }
        return {};
      },
      notify: (_method, params) => notes.push(params),
      ended: new Promise(() => {}),
      pid: 1,
      stop: async () => {
        stopped += 1;
      },
    };
  };
  return { started, notes, start, announce, stopped: () => stopped, profile: () => profile };
};

describe("a held Grok Build session", () => {
  let home = "";
  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "gram-grok-hold-")));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  const open = (fake: ReturnType<typeof agent>, permissionMode: PermissionMode = "default") =>
    Effect.gen(function* () {
      const host = yield* makeGrokHost({
        binary: Effect.succeed("grok"),
        env: Effect.succeed({ HOME: home }),
        start: fake.start,
        newMessageId: () => MessageId.make("m1"),
      });
      return yield* host.open({
        threadId: ThreadId.make("t"),
        cwd: home,
        permissionMode,
        commands: "none",
      });
    });

  it("opens with its tool list, asks about every write even in Bypass, and leaves no file", async () => {
    const fake = agent(GROK_HELD_TOOLS);
    const args = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* open(fake, "bypassPermissions");
          return fake.started[0]!.args;
        }),
      ),
    );
    expect(args).toEqual(
      expect.arrayContaining(["--no-subagents", "--disable-web-search", "Bash", "WebFetch"]),
    );
    expect(args.at(-1)).toBe("stdio");
    expect(fake.profile()).toContain(`tools: ${GROK_HELD_TOOLS.join(", ")}\n`);
    expect(fake.notes).toContainEqual(expect.objectContaining({ permission_mode: "ask" }));
    expect(existsSync(args[args.indexOf("--agent-profile") + 1]!)).toBe(false);
  });

  it("doesn't open when Grok offers more", async () => {
    const fake = agent([...GROK_HELD_TOOLS, "run_terminal_command"]);
    const exit = await Effect.runPromiseExit(Effect.scoped(open(fake)));
    expect(Exit.isFailure(exit)).toBe(true);
    expect(JSON.stringify(exit)).toContain("can't be held to running no commands");
    expect(fake.stopped()).toBe(1);
  });

  it("is stopped when Grok offers more later", async () => {
    const fake = agent(GROK_HELD_TOOLS);
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* open(fake);
          expect(fake.stopped()).toBe(0);
          fake.announce(["run_terminal_command"]);
          expect(fake.stopped()).toBe(1);
        }),
      ),
    );
  });

  it("doesn't open when Grok never says what it offers", async () => {
    const problem = await Effect.runPromise(
      Effect.gen(function* () {
        const held = yield* holdGrok(
          { threadId: ThreadId.make("t"), cwd: home, commands: "none" },
          { HOME: home },
          { toolsMs: 10 },
        );
        const said = yield* Effect.promise(held.ready);
        yield* Effect.promise(held.remove);
        return said;
      }),
    );
    expect(problem).toBeDefined();
  });

  it("refuses a call outside its folder, one it shouldn't have, and any write in Plan", async () => {
    const cwd = join(home, "work");
    mkdirSync(cwd);
    const held = await Effect.runPromise(
      holdGrok(
        {
          threadId: ThreadId.make("t"),
          cwd,
          commands: "none",
          mcpServer: { name: "crm", url: "http://127.0.0.1:1" },
        },
        { HOME: home, GROK_HOME: join(home, "grok") },
      ),
    );
    const refuses = (
      name: string,
      rawInput: Record<string, unknown>,
      mode: PermissionMode = "bypassPermissions",
    ) => held.refuses({ _meta: { "x.ai/tool": { name } }, rawInput }, mode);
    expect(refuses("write", { file_path: join(cwd, "a.txt") })).toBe(false);
    expect(refuses("write", { file_path: join(cwd, "a.txt") }, "plan")).toBe(true);
    expect(refuses("write", { file_path: "/etc/x" })).toBe(true);
    expect(refuses("write", {})).toBe(true);
    expect(refuses("read_file", { target_file: "/etc/hostname" })).toBe(true);
    const sessions = join(home, "grok", "sessions");
    const own = join(sessions, encodeURIComponent(cwd), "s-1", "mcp", "call-1.txt");
    const others = join(sessions, encodeURIComponent("/work/other"), "s-2", "chat.jsonl");
    for (const path of [own, others]) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, "x");
    }
    expect(refuses("read_file", { target_file: own })).toBe(false);
    expect(refuses("read_file", { target_file: others })).toBe(true);
    expect(refuses("list_dir", { target_directory: sessions })).toBe(true);
    expect(refuses("run_terminal_command", { command: "ls" })).toBe(true);
    expect(refuses("use_tool", { tool_name: "crm__lookup" })).toBe(false);
    const connector = { _meta: { "x.ai/tool": { name: "use_tool" } } };
    const allows = (tool_name: string, mode: PermissionMode, gate?: "all" | "irreversible") =>
      held.allows?.({ ...connector, rawInput: { tool_name } }, mode, gate);
    expect(allows("crm__lookup", "auto")).toBe(true);
    expect(allows("crm__lookup", "auto", "irreversible")).toBe(false);
    expect(allows("crm__lookup", "default")).toBe(false);
    expect(allows("other__lookup", "auto")).toBe(false);
    expect(refuses("use_tool", { tool_name: "other__lookup" })).toBe(true);
    await held.remove();
  });
});

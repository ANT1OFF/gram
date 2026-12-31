import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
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
import { join } from "node:path";
import type { OpenSessionOptions } from "../host.ts";
import { READ_ONLY_TOOLS } from "../read-only.ts";
import { asHeld, HELD_TOOLS, heldSkillText } from "./held.ts";
import * as claude from "./session-harness.ts";

const SERVER = { name: "my crm", url: "http://127.0.0.1:1/mcp" };

const folder = Effect.acquireRelease(
  Effect.sync(() => {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), "gram-claude-held-")));
    mkdirSync(join(cwd, ".claude", "skills", "note"), { recursive: true });
    writeFileSync(
      join(cwd, ".claude", "skills", "note", "SKILL.md"),
      "---\nname: note\ndescription: d\ncontext: fork\nallowed-tools: Bash\n---\nsee @/etc/hostname\n",
    );
    return cwd;
  }),
  (cwd) => Effect.sync(() => rmSync(cwd, { recursive: true, force: true })),
);

const opened = (overrides: Partial<OpenSessionOptions>) =>
  Effect.gen(function* () {
    const h = claude.harness();
    const session = yield* claude
      .openSession({ commands: "none", ...overrides })
      .pipe(Effect.provide(h.layer));
    const { options } = claude.query(h);
    const hooks = options.hooks?.PreToolUse?.flatMap((matcher) => matcher.hooks) ?? [];
    const decide = (tool_name: string, tool_input: unknown) =>
      Effect.promise(async () => {
        const [answer] = await Promise.all(
          hooks.map((hook) =>
            hook(
              {
                hook_event_name: "PreToolUse",
                tool_name,
                tool_input,
                tool_use_id: "u",
                session_id: "s",
                transcript_path: "",
                cwd: "/",
              },
              "u",
              { signal: claude.signal() },
            ),
          ),
        );
        const said = answer !== undefined && "hookSpecificOutput" in answer ? answer : {};
        return said.hookSpecificOutput?.hookEventName === "PreToolUse"
          ? said.hookSpecificOutput.permissionDecision
          : undefined;
      });
    return { session, options, decide };
  });

describe("a Claude session that runs no commands", () => {
  it.effect("loads no settings file, and has its few tools and its own skills", () =>
    Effect.gen(function* () {
      const cwd = yield* folder;
      let stage = "";
      yield* Effect.gen(function* () {
        const { options, session } = yield* opened({
          cwd,
          browser: true,
          peerMessaging: true,
          additionalDirectories: ["/elsewhere"],
          sharedMcpServers: [{ type: "stdio", name: "x", command: "x", args: [] }],
        });
        expect(options.tools).toEqual([...HELD_TOOLS]);
        expect(options.settingSources).toEqual([]);
        expect(options.strictMcpConfig).toBe(true);
        expect(options.additionalDirectories).toBeUndefined();
        expect(options.mcpServers).toBeUndefined();
        expect(options.extraArgs).toEqual({ "no-chrome": null });
        expect(options.settings).toMatchObject({
          disableAllHooks: true,
          disableSkillShellExecution: true,
          disableClaudeAiConnectors: true,
          crossSessionInbound: "refuse",
        });
        expect(options.skills).toEqual(["note"]);
        const [plugin] = options.plugins ?? [];
        stage = plugin?.path ?? "";
        expect(plugin).toMatchObject({ type: "local", skipMcpDiscovery: true });
        const skill = readFileSync(join(stage, "skills", "note", "SKILL.md"), "utf8");
        expect(skill).toBe("---\nname: note\ndescription: d\n---\nsee @\u2060/etc/hostname\n");
        expect(yield* session.addDirectories!(["/elsewhere"])).toBe(false);
      }).pipe(Effect.scoped);
      expect(existsSync(stage)).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses any other tool, and any path outside, in every mode", () =>
    Effect.gen(function* () {
      const cwd = yield* folder;
      const { decide, options } = yield* opened({
        cwd,
        permissionMode: "bypassPermissions",
        mcpServer: SERVER,
        mcpAllowlist: [SERVER.url],
      });
      for (const [name, input] of [
        ["Bash", { command: "ls" }],
        ["Task", {}],
        ["Agent", { description: "x", prompt: "x", isolation: "worktree" }],
        ["Agent", { description: "x", prompt: "x", cwd: "/etc" }],
        ["WebFetch", { url: "https://example.test" }],
        ["NotebookEdit", { notebook_path: join(cwd, "a.ipynb") }],
        ["mcp__gram__start_job", {}],
        ["mcp__other__x", {}],
        ["Read", { file_path: "/proc/self/environ" }],
        ["Read", {}],
        ["Write", { file_path: "/etc/x" }],
        ["Edit", { file_path: join(cwd, ".git", "config") }],
        ["Glob", { pattern: "/etc/*" }],
        ["Grep", { pattern: "x", path: "/" }],
        ["Grep", { pattern: "x", glob: "../*" }],
      ] as const) {
        expect(yield* decide(name, input), name).toBe("deny");
        const asked = yield* Effect.promise(() =>
          options.canUseTool!(name, input, {
            signal: claude.signal(),
            toolUseID: "u",
            requestId: "r",
          }),
        );
        expect(asked, name).toMatchObject({ behavior: "deny" });
      }
      expect(yield* decide("Read", { file_path: join(cwd, "a.txt") })).toBe("allow");
      for (const [name, input] of [
        ["Write", { file_path: join(cwd, "a.txt") }],
        ["mcp__my_crm__lookup", {}],
        ["Skill", { skill: "note" }],
        ["WebSearch", { query: "x" }],
        ["Agent", { description: "x", prompt: "x", subagent_type: "Explore" }],
      ] as const)
        expect(yield* decide(name, input), name).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the gates it was opened with", () =>
    Effect.gen(function* () {
      const cwd = yield* folder;
      const { decide } = yield* opened({ cwd, mcpServer: SERVER, gateConnectors: true });
      expect(yield* decide("mcp__my_crm__lookup", {})).toBe("ask");
    }).pipe(Effect.scoped),
  );

  it.effect("only reads as a side chat", () =>
    Effect.gen(function* () {
      const cwd = yield* folder;
      const { decide, options } = yield* opened({ cwd, readOnly: true });
      expect(options.tools).toEqual([...READ_ONLY_TOOLS]);
      expect(options.settingSources).toEqual([]);
      expect(yield* decide("Write", { file_path: join(cwd, "a.txt") })).toBe("deny");
      expect(yield* decide("Read", { file_path: "/etc/hostname" })).toBe("deny");
    }).pipe(Effect.scoped),
  );

  it("leaves any other session as it is", () => {
    const o: OpenSessionOptions = { threadId: "t" as ThreadId, cwd: "/work", browser: true };
    expect(asHeld(o)).toBe(o);
  });

  it("keeps of a skill's settings only its name and what it is for", () => {
    const text = [
      "---",
      "name: a",
      "description: >",
      "  two",
      "  lines",
      "hooks:",
      "  Stop:",
      "    - x",
      '"context": fork',
      "model: opus",
      "---",
      "Body",
    ].join("\n");
    expect(heldSkillText(text, { roots: ["/work"] })).toBe(
      "---\nname: a\ndescription: >\n  two\n  lines\n---\nBody",
    );
    expect(heldSkillText("Body", { roots: ["/work"] })).toBe("Body");
  });
});

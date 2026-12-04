import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";
import { attachedDenyRules, rebaseDenyRule } from "./attached-deny.ts";
import { harness, openSession, query } from "./session-harness.ts";

describe("an attached repo's deny rules", () => {
  it("land on that repo's files only, and keep what meant the same anywhere", () => {
    expect(rebaseDenyRule("Read(./.env)", "/w/b")).toBe("Read(//w/b/.env)");
    expect(rebaseDenyRule("Read(./**/.env.*)", "/w/b")).toBe("Read(//w/b/**/.env.*)");
    expect(rebaseDenyRule("Edit(/src/**)", "/w/b")).toBe("Edit(//w/b/src/**)");
    expect(rebaseDenyRule("Read(*.pem)", "/w/b/")).toBe("Read(//w/b/**/*.pem)");
    expect(rebaseDenyRule("Read(~/.ssh/**)", "/w/b")).toBe("Read(~/.ssh/**)");
    expect(rebaseDenyRule("Read(//etc/shadow)", "/w/b")).toBe("Read(//etc/shadow)");
    expect(rebaseDenyRule("Bash(git push:*)", "/w/b")).toBe("Bash(git push:*)");
    expect(rebaseDenyRule("mcp__github__merge_pull_request", "/w/b")).toBe(
      "mcp__github__merge_pull_request",
    );
  });

  it("are read from each folder's checked-in settings beside the working directory", async () => {
    const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), "attached-deny-"));
    const repo = (name: string, settings?: string) => {
      const root = nodePath.join(dir, name);
      fs.mkdirSync(nodePath.join(root, ".claude"), { recursive: true });
      if (settings !== undefined)
        fs.writeFileSync(nodePath.join(root, ".claude", "settings.json"), settings);
      return root;
    };
    const a = repo("a", JSON.stringify({ permissions: { deny: ["Read(./a-only)"] } }));
    const b = repo(
      "b",
      JSON.stringify({
        permissions: { deny: ["Read(./.env)", "mcp__x"], allow: ["Bash(*)"] },
        hooks: {},
      }),
    );
    const broken = repo("broken", "{ not json");
    const none = repo("none");
    expect(await attachedDenyRules(a, [b, broken, none, nodePath.join(a, "sub")])).toEqual([
      `Read(/${b}/.env)`,
      "mcp__x",
    ]);
  });

  it.effect("keeps an attached repo's deny rules at open and when a folder is added live", () =>
    Effect.gen(function* () {
      const other = fs.mkdtempSync(nodePath.join(os.tmpdir(), "gram-claude-attached-"));
      fs.mkdirSync(nodePath.join(other, ".claude"));
      fs.writeFileSync(
        nodePath.join(other, ".claude", "settings.json"),
        JSON.stringify({ permissions: { deny: ["Read(./.env)"] } }),
      );
      const h = harness();
      const session = yield* openSession({ additionalDirectories: [other] }).pipe(
        Effect.provide(h.layer),
      );
      const deny = [`Read(/${other}/.env)`];
      expect(query(h).options.settings).toMatchObject({ permissions: { deny } });
      // A live add replaces the flag settings' permissions whole, so it carries the deny rules too.
      expect(yield* session.addDirectories!([other, "/elsewhere"])).toBe(true);
      expect(query(h).calls.at(-1)).toBe(
        `applyFlagSettings:${JSON.stringify({ permissions: { additionalDirectories: [other, "/elsewhere"], deny } })}`,
      );
    }),
  );
});

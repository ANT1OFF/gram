import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";
import { attachedRulesNote, readContainedOn, readRepoRules } from "./attached-rules.ts";

const noHosts = { get: () => Effect.die("this machine's files are read here") };

const repoWith = (files: Record<string, string>) => {
  const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), "attached-rules-"));
  for (const [name, text] of Object.entries(files))
    fs.writeFileSync(nodePath.join(dir, name), text);
  return dir;
};

const rulesOf = (path: string) =>
  readRepoRules({ name: "depot", path }, readContainedOn(noHosts)({ kind: "worktree", path }));

describe("an attached repo's rules", () => {
  it.effect("come from AGENTS.md, else CLAUDE.md, and from no file outside the repo", () =>
    Effect.gen(function* () {
      const both = repoWith({ "AGENTS.md": "agents", "CLAUDE.md": "claude" });
      expect((yield* rulesOf(both))?.text).toBe("agents");
      const claude = repoWith({ "CLAUDE.md": "claude" });
      expect(yield* rulesOf(claude)).toEqual({
        repo: { name: "depot", path: claude },
        file: nodePath.join(claude, "CLAUDE.md"),
        text: "claude",
      });
      expect(yield* rulesOf(repoWith({}))).toBeUndefined();
      // A link out of the repo would put another file, perhaps a key, in the prompt: it is skipped.
      const outside = repoWith({ id_ed25519: "PRIVATE KEY" });
      const linked = repoWith({});
      fs.symlinkSync(nodePath.join(outside, "id_ed25519"), nodePath.join(linked, "AGENTS.md"));
      expect((yield* rulesOf(linked))?.text).toBeUndefined();
    }),
  );

  it("are cut per repo and in all, each naming its file for the rest", () => {
    const rules = ["a", "b", "c"].map((name) => ({
      repo: { name, path: `/w/${name}` },
      file: `/w/${name}/AGENTS.md`,
      text: `${"x".repeat(299)}\n`.repeat(10),
    }));
    const note = attachedRulesNote(rules, { perRepo: 1_000, total: 1_500 })!;
    expect(note).toContain("Rules for a at /w/a, from /w/a/AGENTS.md:");
    expect(note).toContain("[Cut at 899 of 2999 characters. Read the rest in /w/a/AGENTS.md.]");
    expect(note).toContain("[Cut at 599 of 2999 characters. Read the rest in /w/b/AGENTS.md.]");
    expect(note).toContain(
      "Rules for c at /w/c, from /w/c/AGENTS.md:\nNot shown here. Read /w/c/AGENTS.md",
    );
    expect(note.length).toBeLessThan(1_500 + 1_000);
    expect(attachedRulesNote([])).toBeUndefined();
  });
});

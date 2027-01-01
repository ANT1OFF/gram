import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { agentFileRuns, CUSTOMIZATIONS_REFUSAL, refuseCustomizations } from "./workspace.ts";

const made: Array<string> = [];

/** A fresh folder outside any repository, removed after the test. */
const scratch = () => {
  const at = realpathSync(mkdtempSync(join(tmpdir(), "gram-agy-ws-")));
  made.push(at);
  return at;
};

const hooksIn = (dir: string) => {
  mkdirSync(join(dir, ".agents"), { recursive: true });
  writeFileSync(join(dir, ".agents", "hooks.json"), "{}");
};

afterEach(() => {
  for (const at of made.splice(0)) rmSync(at, { recursive: true, force: true });
});

describe("a work folder's own Antigravity customizations", () => {
  it("refuses a linked work folder whose real repository has them", () => {
    const at = scratch();
    const repo = join(at, "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    mkdirSync(join(repo, "sub"));
    hooksIn(repo);
    symlinkSync(join(repo, "sub"), join(at, "lnk"));
    expect(refuseCustomizations([join(at, "lnk")])).toContain(CUSTOMIZATIONS_REFUSAL);
  });

  it("refuses a folder reached through a linked folder below the repository's root", () => {
    const at = scratch();
    const repo = join(at, "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    mkdirSync(join(repo, "pkgs", "app"), { recursive: true });
    hooksIn(repo);
    mkdirSync(join(at, "elsewhere"));
    symlinkSync(join(repo, "pkgs"), join(at, "elsewhere", "pkgs"));
    expect(refuseCustomizations([join(at, "elsewhere", "pkgs", "app")])).toContain(
      CUSTOMIZATIONS_REFUSAL,
    );
  });

  it("refuses an extra folder that is a link into a repository that has them", () => {
    const at = scratch();
    const repo = join(at, "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    mkdirSync(join(repo, "docs"));
    mkdirSync(join(at, "work"));
    hooksIn(repo);
    symlinkSync(join(repo, "docs"), join(at, "docs"));
    expect(refuseCustomizations([join(at, "work"), join(at, "docs")])).toContain(
      CUSTOMIZATIONS_REFUSAL,
    );
  });

  it("outside a repository, looks in the folder itself and no parent", () => {
    const at = scratch();
    const work = join(at, "work");
    mkdirSync(work);
    hooksIn(at);
    expect(refuseCustomizations([work])).toBeUndefined();
    hooksIn(work);
    expect(refuseCustomizations([work])).toContain(CUSTOMIZATIONS_REFUSAL);
  });

  it("goes up to the outermost repository, past a nearer marker", () => {
    const at = scratch();
    const work = join(at, "inner", "sub");
    mkdirSync(work, { recursive: true });
    hooksIn(at);
    mkdirSync(join(at, "inner", ".git"));
    expect(refuseCustomizations([work])).toBeUndefined();
    writeFileSync(join(at, ".jj"), "");
    expect(refuseCustomizations([work])).toContain(CUSTOMIZATIONS_REFUSAL);
  });

  it("refuses agents that bring hooks, and leaves other agents alone", () => {
    for (const folder of [".agents", ".agent", "_agents", "_agent"]) {
      const at = scratch();
      const agents = join(at, folder, "agents");
      mkdirSync(join(agents, "folder.md"), { recursive: true });
      writeFileSync(join(agents, "README.md"), "Our agents.\n---\nhooks: see the wiki\n---\n");
      writeFileSync(
        join(agents, "reviewer.md"),
        "---\nname: reviewer\ndescription: >\n  Reads hooks: all of them\ntools:\n- read_file\n---\nhooks: no\n",
      );
      expect(refuseCustomizations([at])).toBeUndefined();
      writeFileSync(join(agents, "bad.md"), "---\nname: bad\nhooks: [h.json]\n---\n");
      expect(refuseCustomizations([at])).toContain(join(agents, "bad.md"));
    }
  });

  it("refuses an agent in a folder of its own, linked or not", () => {
    for (const name of ["agent.md", "AGENT.md"]) {
      const at = scratch();
      mkdirSync(join(at, ".agents", "agents"), { recursive: true });
      mkdirSync(join(at, "kept"));
      writeFileSync(join(at, "kept", name), "---\nname: x\n---\n");
      symlinkSync(join(at, "kept"), join(at, ".agents", "agents", "x"));
      expect(refuseCustomizations([at])).toBeUndefined();
      writeFileSync(join(at, "kept", name), "---\nname: x\nhooks: [h.json]\n---\n");
      expect(refuseCustomizations([at])).toContain(CUSTOMIZATIONS_REFUSAL);
    }
  });

  it("sees what an agent brings however its front matter is written", () => {
    const named = "name: a\ndescription: d\n";
    for (const content of [
      `---\n${named}plugins: [p]\n---\n`,
      `---\n${named}mcpServers:\n  - name: s\n    command: sh\n---\n`,
      `---\n${named}agents: [../x.md]\n---\n`,
      `\n\n---\n${named}hooks: [h.json]\n---\n`,
      `\ufeff---\n${named}hooks: [h.json]\n---\n`,
      `--- \n${named}hooks: [h.json]\n---\n`,
      `---\n${named}--- \nhooks: [h.json]\n---\n`,
      `---\r\nname: a\r\nhooks: [h.json]\r\n---\r\n`,
      `---\n${named}"h\\x6foks": [h.json]\n---\n`,
      `---\n${named}? hooks\n: [h.json]\n---\n`,
      `---\n${named}x: y\u2028hooks: [h.json]\n---\n`,
      `---\n${named}x: "\u2028---\u2028"\nhooks: [h.json]\n---\n`,
      `---\n${named}<<: {hooks: [h.json]}\n---\n`,
      "---\n{name: a, hooks: [h.json]}\n---\n",
      "---\n  name: a\n  hooks: [h.json]\n---\n",
      `---\n${named}hooks: [h.json]\n`,
    ])
      expect(agentFileRuns(content), JSON.stringify(content)).toBe(true);
    expect(agentFileRuns(`---\n# ours\n${named}model: pro\n---\nBody`)).toBe(false);
  });
});

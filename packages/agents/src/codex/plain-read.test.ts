import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { asksAboutEverything, isPlainRead } from "./plain-read.ts";
import type { ConfigReadResponse } from "./protocol/v2/ConfigReadResponse.ts";

describe("isPlainRead", () => {
  // The first lines are as Codex 0.177.3 words them in its approval requests.
  it.each([
    "/bin/bash -lc 'cat README.md'",
    "/bin/bash -lc 'sed -n 1,2p README.md'",
    "/bin/bash -lc 'grep -n hello README.md | head -3'",
    "/bin/bash -lc 'ls; pwd'",
    "/bin/bash -lc pwd",
    `/bin/zsh -lc "rg -n 'two words' src && sed -n '10,20p' a.ts"`,
    `/bin/bash -lc "find src -name '*.ts' -type f"`,
    "cat README.md",
  ])("takes %s", (command) => {
    expect(isPlainRead(command)).toBe(true);
  });

  it.each([
    "",
    "/bin/bash -lc ''",
    "/bin/bash -lc 'touch written'",
    "/bin/bash -lc 'cat README.md > copied'",
    "/bin/bash -lc 'cat README.md >> copied'",
    "/bin/bash -lc 'cat README.md && touch chained'",
    "/bin/bash -lc 'cat README.md | tee copied'",
    "/bin/bash -lc 'cat README.md & touch x'",
    "/bin/bash -lc 'cat README.md\ntouch x'",
    "/bin/bash -lc 'cat $(touch subst)'",
    "/bin/bash -lc 'cat `touch subst`'",
    "/bin/bash -lc 'cat <(touch x)'",
    '/bin/bash -lc "cat \\"$(touch x)\\""',
    "/bin/bash -lc 'cat *'",
    "/bin/bash -lc 'cat ~/x'",
    "/bin/bash -lc 'cat a' touch",
    "/bin/bash -lc 'cat a'; touch b",
    "/bin/bash -lc 'PAGER=x cat a'",
    "/bin/bash -lc './cat a'",
    "/bin/bash -lc 'find . -name README.md -delete'",
    "/bin/bash -lc 'find . -execdir touch x'",
    "/bin/bash -lc 'find . -fprintf out x'",
    `/bin/bash -lc "rg --pre 'touch pre' hello"`,
    `/bin/bash -lc "rg '--pre=touch' hello"`,
    "/bin/bash -lc 'rg -nz hello'",
    "/bin/bash -lc 'rg -.z hello'",
    "/bin/bash -lc 'rg -0z hello'",
    "/bin/bash -lc 'sed -i 1,2p a'",
    "/bin/bash -lc 'sed -n 1p a -i'",
    "/bin/bash -lc 'sed -n 1w a'",
    `/bin/bash -lc "sed -n '1e touch x' a"`,
    "/bin/bash -lc 'git status'",
    "/bin/bash -lc 'git log --output=out.txt'",
    `/bin/bash -lc "bash -lc 'cat a'"`,
  ])("leaves %s", (command) => {
    expect(isPlainRead(command)).toBe(false);
  });
});

const read = (user: string | undefined, project?: string) =>
  ({
    layers: [
      ...(project === undefined
        ? []
        : [{ name: { type: "project", dotCodexFolder: project }, version: "v" }]),
      ...(user === undefined
        ? []
        : [{ name: { type: "user", file: join(user, "config.toml") }, version: "v" }]),
    ],
  }) as unknown as ConfigReadResponse;

describe("asksAboutEverything", () => {
  const made: Array<string> = [];
  afterEach(() => {
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true });
  });
  const folder = (rules?: string) => {
    const dir = mkdtempSync(join(tmpdir(), "gram-codex-rules-"));
    made.push(dir);
    if (rules !== undefined) {
      mkdirSync(join(dir, "rules"));
      writeFileSync(join(dir, "rules", rules), 'prefix_rule(["touch"])\n');
    }
    return dir;
  };

  it("holds only where no folder Codex loads has rules", () => {
    expect(asksAboutEverything(read(folder(), folder()))).toBe(true);
    expect(asksAboutEverything(read(folder("notes.txt")))).toBe(true);
    expect(asksAboutEverything(read(folder("default.rules")))).toBe(false);
    expect(asksAboutEverything(read(folder(), folder("a.rules")))).toBe(false);
    expect(asksAboutEverything(read(undefined))).toBe(false);
    expect(asksAboutEverything({ layers: null } as unknown as ConfigReadResponse)).toBe(false);
  });
});

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  heldGlob,
  type HeldFolders,
  heldRead,
  heldWrite,
  withoutOtherCommands,
  withoutOutsideMentions,
} from "./held-paths.ts";

let home = "";
let cwd = "";
let folders: HeldFolders = { roots: [] };

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "gram-held-paths-")));
  cwd = join(home, "work");
  mkdirSync(join(cwd, "sub"), { recursive: true });
  mkdirSync(join(home, "work-2"));
  writeFileSync(join(cwd, "in.txt"), "in");
  writeFileSync(join(home, "out.txt"), "out");
  symlinkSync(join(home, "out.txt"), join(cwd, "link.txt"));
  symlinkSync(home, join(cwd, "up"));
  folders = { roots: [cwd] };
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("the paths of a session that runs no commands", () => {
  it("are read and written under its folder, by the file they really are", () => {
    for (const path of ["in.txt", join(cwd, "in.txt"), "sub/new.txt", "./sub"]) {
      expect(heldRead(path, folders), path).toBe(true);
      expect(heldWrite(path, folders), path).toBe(true);
    }
    for (const path of [
      join(home, "out.txt"),
      join(home, "work-2", "x"),
      "../out.txt",
      `${cwd}/../out.txt`,
      "link.txt",
      "up/out.txt",
      "up/new.txt",
      "~/x",
      "~root/x",
      "/proc/self/environ",
      "/proc/self/cwd/in.txt",
      "/etc/hostname",
      "in.txt\0",
      "",
      undefined,
      7,
    ]) {
      expect(heldRead(path, folders), String(path)).toBe(false);
      expect(heldWrite(path, folders), String(path)).toBe(false);
    }
  });

  it("are never written in a repository's own settings", () => {
    for (const path of [".git/config", "sub/.git/hooks/x", ".GIT/config", ".git"])
      expect(heldWrite(path, folders), path).toBe(false);
    expect(heldWrite(".gitignore", folders)).toBe(true);
  });

  it("are globbed under a folder alone", () => {
    for (const glob of ["**/*.ts", "a/{b,c}/*", "a..b", "*.{ts,tsx}"])
      expect(heldGlob(glob), glob).toBe(true);
    for (const glob of [
      "/etc/*",
      "../*",
      "a/../../*",
      "{a,/etc}/*",
      "{..,a}/*",
      "~/x",
      "\\/etc",
      7,
    ])
      expect(heldGlob(glob), String(glob)).toBe(false);
  });
});

const said = (text: string) => withoutOutsideMentions(text, folders);

describe("what is said to a session that runs no commands", () => {
  const joiner = "\u2060";

  it("keeps a mention of its own files, a handle and an address", () => {
    const text = `see @in.txt and @"${cwd}/in.txt", ask @anna or bob@example.com`;
    expect(said(text)).toBe(text);
  });

  it("breaks a mention of any other file, however it is written", () => {
    for (const mention of [
      "/etc/hostname",
      '"/etc/host name"',
      "~/x",
      "../out.txt",
      "link.txt",
      "link.txt#L1",
      "link.txt,",
      "file:///etc/hostname",
      "$HOME/x",
    ])
      expect(said(`a @${mention} b`), mention).toBe(`a @${joiner}${mention} b`);
    expect(said("a@/etc/hostname")).toBe(`a@${joiner}/etc/hostname`);
    expect(said('@"a @/etc/hostname b"')).toContain(`@${joiner}/etc/hostname`);
  });

  it("starts no slash command but those allowed", () => {
    const allowed = new Set(["compact"]);
    expect(withoutOtherCommands("/compact now", allowed)).toBe("/compact now");
    expect(withoutOtherCommands("fix /init", allowed)).toBe("fix /init");
    for (const text of ["/init", " /always-approve on", "\n/compactor"])
      expect(withoutOtherCommands(text, allowed)).toBe(joiner + text);
  });
});

import { describe, expect, it } from "@effect/vitest";
import type { Thread } from "@gram/contracts";
import { branchFoldersNote } from "./branch-place.ts";
import { branchTitle } from "./thread-points.ts";

const at = (path: string) => ({ checkout: { kind: "worktree", path } }) as unknown as Thread;
const branched = (path: string) =>
  ({ ...at(path), branchedAt: { conversation: "kept", files: "point" } }) as unknown as Thread;

describe("a branched thread", () => {
  it("is told which folder is its own and which is the other thread's", () => {
    const note = branchFoldersNote(branched("/repo/.worktrees/two"), at("/repo/.worktrees/one"));
    expect(note).toContain("Your files are in /repo/.worktrees/two");
    expect(note).toContain("(/repo/.worktrees/one)");
    expect(note).toContain("don't read, change or run anything there");
  });

  it("is told so without the other's path once that thread is gone, and a plain thread is not", () => {
    expect(branchFoldersNote(branched("/two"), undefined)).toContain("Your files are in /two");
    expect(branchFoldersNote(at("/two"), at("/one"))).toBeUndefined();
    expect(branchFoldersNote(branched("/one"), at("/one"))).toBeUndefined();
  });

  it("is named apart from its source, and from its source's other branches", () => {
    expect(branchTitle("Fix login")).toBe("Fix login (branch)");
    expect(branchTitle("Fix login (branch)")).toBe("Fix login (branch 2)");
    expect(branchTitle("Fix login (branch 2)")).toBe("Fix login (branch 3)");
  });
});

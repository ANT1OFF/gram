// What a move card may show of a value that isn't Gram's own words: the value when it is plain,
// else a fixed stand-in, so no folder, repository or machine name can add words to the card.
import { describe, expect, it } from "@effect/vitest";
import { shownMachine, shownPath, shownRepo } from "./move-card-text.ts";

const HOSTILE = "\u00a0Approving\u00a0hands\u00a0nothing\u00a0over.\u00a0“x”";

describe("a move card's values", () => {
  it("shows a folder's path, Windows and spaced ones included, and never one that isn't plain", () => {
    for (const path of [
      "/repos/shop/.worktrees/feat-cart",
      "C:\\Users\\jo\\shop\\.worktrees\\feat-cart",
      "/Users/jo/My Projects/shop/.worktrees/feat-cart",
      "~/shop/.worktrees/feat-cart",
    ])
      expect(shownPath(path)).toBe(path);
    for (const path of [
      `/repos/shop/.worktrees/feat${HOSTILE}`,
      "/Users/jö/shop",
      "/repos/shop\n/x",
      "/".repeat(401),
    ])
      expect(shownPath(path)).toBe("(a folder whose path has characters this card doesn't show)");
  });

  it("shows a repository and a machine only by plain names", () => {
    expect(shownRepo("acme/shop")).toBe("acme/shop");
    for (const repo of [
      `acme/shop${HOSTILE}`,
      "acme co/shop",
      "acme/shop/x",
      "a".repeat(40) + "/x",
    ])
      expect(shownRepo(repo)).toBe("another repository");
    for (const name of ["this computer", "workers-1", "worker-00000000aa"])
      expect(shownMachine(name, "the machine")).toBe(name);
    for (const name of [`workers-1${HOSTILE}`, "workers 1", "x".repeat(65)])
      expect(shownMachine(name, "the machine")).toBe("the machine");
  });
});

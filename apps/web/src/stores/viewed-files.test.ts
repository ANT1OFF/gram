import type { DiffFile } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import { fileFingerprint, keptMarks, viewedState } from "./viewed-files";

const file = (over: Partial<DiffFile> = {}): DiffFile => ({
  path: "a.ts",
  status: "modified",
  additions: 1,
  deletions: 1,
  patch: "@@ -1 +1 @@\n-a\n+b\n",
  binary: false,
  tooLarge: false,
  ...over,
});

describe("viewedState", () => {
  const before = fileFingerprint(file(), "s1");
  const marks = { "a.ts": { uncommitted: before } };

  it("comes back as changed when the patch differs", () => {
    const after = fileFingerprint(file({ patch: "@@ -1 +1 @@\n-a\n+c\n" }), "s1");
    expect(viewedState(marks, "a.ts", "uncommitted", before)).toBe("viewed");
    expect(viewedState(marks, "a.ts", "uncommitted", after)).toBe("changed");
  });

  it("carries the same patch to another scope, and says nothing of a different one there", () => {
    expect(viewedState(marks, "a.ts", "branch", before)).toBe("viewed");
    expect(viewedState(marks, "a.ts", "branch", "other")).toBeUndefined();
  });

  it("reopens a file with no patch to compare when the checkout changes", () => {
    const large = file({ patch: "", tooLarge: true });
    expect(fileFingerprint(large, "s1")).not.toBe(fileFingerprint(large, "s2"));
    expect(fileFingerprint(file(), "s1")).toBe(fileFingerprint(file(), "s2"));
  });
});

describe("keptMarks", () => {
  it("drops what isn't a mark and keeps the hundred threads marked last", () => {
    const raw = Object.fromEntries(
      Array.from({ length: 101 }, (_, at) => [`t${at}`, { at, files: { a: { branch: "x" } } }]),
    );
    const kept = keptMarks({ ...raw, bad: 1, worse: { at: "now", files: {} } });
    expect(Object.keys(kept)).toHaveLength(100);
    expect(kept["t0"]).toBeUndefined();
    expect(keptMarks("nonsense")).toEqual({});
  });
});

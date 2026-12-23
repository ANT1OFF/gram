import type { DiffFile } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import { treeOrder } from "./diff-tree-model";
import { reviewKind, reviewTree } from "./review-order";

const file = (path: string): DiffFile => ({
  path,
  status: "modified",
  additions: 1,
  deletions: 0,
  patch: "",
  binary: false,
  tooLarge: false,
});

describe("reviewKind", () => {
  it.each([
    ["src/latest.ts", "source"],
    ["src/contest/spec-sheet.ts", "source"],
    ["src/retry.test.ts", "test"],
    ["pkg/retry_test.go", "test"],
    ["tools/test_retry.py", "test"],
    ["src/RetryTest.java", "test"],
    ["apps/web/e2e/layout.ts", "test"],
    ["src/__snapshots__/a.test.ts.snap", "generated"],
    ["src/routeTree.gen.ts", "generated"],
    ["bun.lock", "generated"],
  ])("%s is %s", (path, kind) => {
    expect(reviewKind(path)).toBe(kind);
  });
});

describe("reviewTree", () => {
  it("lists source, then tests, then generated files", () => {
    const nodes = reviewTree(["bun.lock", "src/a.test.ts", "src/b.ts", "src/a.ts"].map(file));
    expect(nodes.map((node) => node.kind)).toEqual(["section", "section", "section"]);
    expect(treeOrder(nodes).map((f) => f.path)).toEqual([
      "src/a.ts",
      "src/b.ts",
      "src/a.test.ts",
      "bun.lock",
    ]);
  });

  it("has no sections when every file is of one kind", () => {
    expect(reviewTree([file("src/a.ts")])[0]?.kind).toBe("dir");
  });
});

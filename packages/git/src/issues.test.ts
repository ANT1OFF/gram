import { describe, expect, it } from "vitest";
import { parseIssueOrPr, parseIssueSearch, startFromSearchArgs } from "./issues.ts";

describe("parseIssueOrPr", () => {
  it("tells an issue from a PR, and a merged PR from a closed one", () => {
    const base = {
      number: 7,
      title: "T",
      body: "B",
      state: "closed",
      html_url: "https://github.com/example/api/issues/7",
    };
    expect(parseIssueOrPr(JSON.stringify(base))).toMatchObject({
      kind: "issue",
      repo: "example/api",
      state: "closed",
      body: "B",
    });
    const pull = { ...base, html_url: "https://github.com/example/api/pull/7" };
    expect(
      parseIssueOrPr(
        JSON.stringify({ ...pull, pull_request: { merged_at: "2026-12-01T10:00:00Z" } }),
      ),
    ).toMatchObject({ kind: "pr", state: "merged" });
    expect(
      parseIssueOrPr(JSON.stringify({ ...pull, pull_request: { merged_at: null } })),
    ).toMatchObject({
      kind: "pr",
      state: "closed",
    });
    expect(parseIssueOrPr("not json")).toBeUndefined();
    expect(parseIssueOrPr(JSON.stringify({ number: 7 }))).toBeUndefined();
  });
});

describe("parseIssueSearch", () => {
  it("reads search hits and drops malformed ones", () => {
    const out = JSON.stringify([
      {
        number: 3,
        title: "A",
        url: "https://github.com/example/api/pull/3",
        state: "OPEN",
        isPullRequest: true,
        repository: { nameWithOwner: "example/api" },
      },
      { title: "no number" },
    ]);
    expect(parseIssueSearch(out)).toEqual([
      {
        kind: "pr",
        repo: "example/api",
        number: 3,
        title: "A",
        url: "https://github.com/example/api/pull/3",
        state: "open",
        body: "",
      },
    ]);
    expect(parseIssueSearch("{}")).toBeUndefined();
  });
});

describe("startFromSearchArgs", () => {
  it("keeps the typed words after --, so one starting with - is never a flag", () => {
    const args = startFromSearchArgs("example/api", "--repo other/x  login");
    expect(args.slice(args.indexOf("--"))).toEqual(["--", "--repo", "other/x", "login"]);
    expect(args.slice(0, args.indexOf("--"))).toContain("example/api");
  });
});

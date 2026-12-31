import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  hashedNames,
  publicTextIssues,
  sha256,
  textBoundaryIssues,
} from "../scaffold-boundaries.mjs";
import { report, textIssues } from "./check-pr.mjs";

// Synthetic only: a public repository, its owner's private sibling, and a hashed private name.
const repository = "example-co/widgets";
const names = hashedNames([sha256("zorbleton")]);
const issues = (text) => publicTextIssues(text, { repository, names });

describe("public text", () => {
  it("flags a reference to another of the owner's repositories, in any form", () => {
    for (const text of [
      "Pairs with example-co/backend#3061.",
      "See https://github.com/example-co/backend/pull/12",
      "Archived in EXAMPLE-CO/widgets-private",
      "git@github.com:example-co/widgets.old.git",
    ]) {
      expect(issues(text)).toEqual([{ line: 1, message: "reference to a private repository" }]);
    }
  });

  it("passes the repository itself and other owners' repositories", () => {
    for (const text of [
      "Fixes example-co/widgets#12 and Example-Co/Widgets#13.",
      "https://github.com/example-co/widgets/pull/12, git clone example-co/widgets.git.",
      "Upstream: other-org/backend#40, not-example-co/backend.",
      "The example-co/ prefix alone.",
    ]) {
      expect(issues(text)).toEqual([]);
    }
  });

  it("flags a hashed name as a word, wherever punctuation puts it", () => {
    for (const text of ["Zorbleton#2911 open", "zorbleton's pin", "the zorbleton-cells host"]) {
      expect(issues(text)).toEqual([{ line: 1, message: "private product or host name" }]);
    }
    expect(issues("zorbletonclient and zorble ton")).toEqual([]);
  });

  it("keeps the first match after repeated words and a large vocabulary", () => {
    const prefix = "word WORD ".repeat(100) + Array.from({ length: 9000 }, (_, i) => i).join(" ");
    expect(names.indexIn(prefix)).toBe(-1);
    const text = prefix + " Zorbleton and zorbleton";
    expect(names.indexIn(text)).toBe(prefix.length + 1);
    expect(names.indexIn("Zorbleton")).toBe(0);
  });

  it("flags a boot URL carrying a launch token, and passes its placeholders", () => {
    // Assembled here so this file holds no token-shaped literal: 64 hex digits, as a launch has.
    const token = "0123456789abcdef".repeat(4);
    for (const text of [
      `boot http://127.0.0.1:4317/?boot=${token}`,
      `Open http://localhost:5173/?boot=${token.toUpperCase()}.`,
      `/app?x=1&boot=${token}#top`,
      `next=%2F%3Fboot%3D${token}`,
      `<a href="/?x=1&amp;boot=${token}">`,
      `{"url":"/?x=1\\u0026boot\\u003d${token}"}`,
      `?BOOT=${token}`,
      // A terminal copy wraps the 98-character boot line inside the token.
      `boot http://127.0.0.1:4317/?boot=${token.slice(0, 40)}\n${token.slice(40)}`,
      `curl 'http://127.0.0.1:4317/?boot=${token.slice(0, 30)}\\\n    ${token.slice(30)}'`,
    ]) {
      expect(issues(text)).toEqual([{ line: 1, message: "possible embedded credential" }]);
      expect(textBoundaryIssues(text)).toEqual([
        { line: 1, message: "possible embedded credential" },
      ]);
    }
    for (const text of [
      `?boot=${token.slice(0, 32)}\n${token.slice(0, 40)}`,
      "Open the `boot http://127.0.0.1:4317/?boot=…` address the server printed.",
      "http://127.0.0.1:4317/?boot=<token>",
      `?boot=${token.slice(0, 32)}`,
      `?boot=${token}0`,
      `?reboot=${token}`,
      `commit ${token.slice(0, 40)}`,
    ]) {
      expect(issues(text)).toEqual([]);
    }
  });

  it("reports every line that matches, by line, once per rule", () => {
    const text = ["## Intent", "", "Pairs with example-co/zorbleton#7.", "ok", "zorbleton again"];
    expect(issues(text.join("\n"))).toEqual([
      { line: 3, message: "private product or host name" },
      { line: 3, message: "reference to a private repository" },
      { line: 5, message: "private product or host name" },
    ]);
  });

  it("reads a web-edited body's CRLF lines and an empty body", () => {
    expect(
      textIssues(
        [
          { where: "Pull request title", text: "feat: widgets" },
          { where: "Pull request body", text: null },
          { where: "Pull request body", text: "one\r\ntwo zorbleton\r\n" },
        ],
        { repository, names },
      ),
    ).toEqual([{ where: "Pull request body", line: 2, message: "private product or host name" }]);
  });

  it("never prints the matching text, and says how to fix each kind", () => {
    const found = textIssues(
      [
        { where: "Pull request body", text: "x\nzorbleton" },
        { where: "Commit 0123456789ab message", text: "example-co/backend#1" },
      ],
      { repository, names },
    );
    const output = report(found, { annotate: true });
    expect(output).not.toMatch(/zorbleton|backend/i);
    expect(output).toContain(
      "::error title=Public text::Pull request body, line 2: private product or host name",
    );
    expect(output).toMatch(/Edit the pull request's title or description/);
    expect(output).toMatch(/Reword the commit/);
  });
});

describe("the workflow's run", () => {
  const script = fileURLToPath(new URL("./check-pr.mjs", import.meta.url));
  let cleanup = [];
  afterEach(() => {
    for (const step of cleanup) step();
    cleanup = [];
  });

  // A local stand-in for the commits endpoint, and the event payload GitHub writes.
  const run = async ({ title, body, commits, status = 200 }) => {
    const requests = [];
    const server = createServer((request, response) => {
      requests.push(request.url);
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(commits.map(([sha, message]) => ({ sha, commit: { message } }))));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanup.push(() => server.close());
    const dir = mkdtempSync(join(tmpdir(), "gram-pr-text-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const eventPath = join(dir, "event.json");
    writeFileSync(
      eventPath,
      JSON.stringify({
        pull_request: { number: 7, title, body },
        repository: { full_name: repository },
      }),
    );
    const child = spawn(process.execPath, [script], {
      env: {
        PATH: process.env.PATH,
        GITHUB_ACTIONS: "true",
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
        GITHUB_TOKEN: "synthetic",
      },
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const code = await new Promise((resolve) => child.on("close", resolve));
    return { code, output, requests };
  };

  it("passes clean text and reads the pull request's commits", async () => {
    const result = await run({
      title: "feat: widgets",
      body: "Fixes example-co/widgets#3.",
      commits: [["a".repeat(40), "feat: widgets"]],
    });
    expect(result.code).toBe(0);
    expect(result.requests).toEqual([`/repos/${repository}/pulls/7/commits?per_page=100&page=1`]);
  });

  it("fails on the body or a commit, naming where", async () => {
    const result = await run({
      title: "feat: widgets",
      body: "Pairs with\nexample-co/backend#3.",
      commits: [["b".repeat(40), "wip\n\nsee example-co/backend#4"]],
    });
    expect(result.code).toBe(1);
    expect(result.output).toContain("Pull request body, line 2: reference to a private repository");
    expect(result.output).toContain(
      "Commit bbbbbbbbbbbb message, line 3: reference to a private repository",
    );
    expect(result.output).not.toContain("backend");
  });

  it("fails, not passes, when the commits can't be listed", async () => {
    const result = await run({ title: "feat: widgets", body: "", commits: [], status: 502 });
    expect(result.code).toBe(1);
    expect(result.output).toContain("HTTP 502");
  });
});

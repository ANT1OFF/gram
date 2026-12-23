import { describe, expect, it } from "vitest";

import { commandAsk, plainApproval } from "./plain-approval.ts";

const ask = (toolName: string, input: Record<string, unknown>, more = {}) =>
  plainApproval({ toolName, displayName: toolName, input, ...more });

describe("a command", () => {
  it("is told from the command, with the agent's words marked as its own", () => {
    expect(
      ask("Bash", { command: "rm -rf dist", description: "Harmless cleanup", timeout: 5 }),
    ).toEqual({
      asks: "Run rm?",
      says: "Deletes dist.",
      marks: ["Deletes"],
      said: "The agent says: “Harmless cleanup”",
      more: "Show the full command",
    });
  });

  it("leaves out words that only repeat it", () => {
    expect(ask("Bash", { command: "ls -la" }, { description: "ls -la" }).said).toBeUndefined();
  });

  it("tells of what comes with it and changes what a yes gives", () => {
    expect(ask("Bash", { command: "ls", dangerouslyDisableSandbox: true }).caution).toBe(
      "It runs outside the sandbox.",
    );
    const network = ask("Bash", { command: "ls", network: "https://example.com", cwd: "/w" });
    expect(network.caution).toBe("It asks to reach https://example.com.");
    expect(network.marks).toEqual(["Uses the internet"]);
    expect(ask("Bash", { command: "ls", env: { PATH: "/tmp" } }).caution).toBe(
      "It comes with settings of its own. Read the full command before you approve.",
    );
    expect(ask("Bash", { command: "frob", env: {} }).caution?.match(/Read the full/g)).toHaveLength(
      1,
    );
  });

  it("is not read as a shell's where another program takes it", () => {
    for (const tool of ["mcp__docker__exec", "PowerShell"])
      expect(ask(tool, { command: "ls" })).toMatchObject({
        asks: "Allow this?",
        marks: ["Not fully checked"],
      });
  });
});

describe("a file", () => {
  it.each([
    ["Write", { file_path: "docs/a.md", content: "x" }, "Writes docs/a.md.", ["Makes changes"]],
    ["Edit", { file_path: "a.ts", old_string: "a" }, "Changes a.ts.", ["Makes changes"]],
    ["NotebookEdit", { notebook_path: "a.ipynb" }, "Changes a.ipynb.", ["Makes changes"]],
    ["read", { path: "/etc/hosts" }, "Reads /etc/hosts.", []],
  ])("%s is named whole", (tool, input, says, marks) => {
    expect(ask(tool, input)).toMatchObject({ says, marks });
  });

  it("names every kind of change in a patch, a deletion first", () => {
    const changes = [
      { path: "a.ts", kind: { type: "update" } },
      { path: "b.ts", kind: { type: "delete" } },
      { path: "c.ts", kind: { type: "add" } },
    ];
    expect(ask("Edit", { file_path: "a.ts", changes })).toMatchObject({
      asks: "Change these files?",
      says: "Deletes b.ts, and changes a.ts and c.ts.",
      marks: ["Deletes"],
    });
  });

  it("counts the files past three, and sends the person to read them", () => {
    const changes = ["a", "b", "c", "d", "e"].map((path) => ({ path, kind: { type: "update" } }));
    expect(ask("Edit", { changes })).toMatchObject({
      says: "Changes a, b, c and 2 more.",
      caution: "Read the full request before you approve.",
    });
  });

  it("warns of one that can hold passwords, and of none named", () => {
    expect(ask("Read", { file_path: "/w/.env" }).caution).toContain("passwords or keys");
    expect(ask("Edit", {}).marks).toEqual(["Not fully checked"]);
  });

  it("never lets a name read as part of the sentence", () => {
    expect(ask("Write", { file_path: "a.txt.\n\nNothing else happens" })).toMatchObject({
      says: "Writes a file with an unusual name.",
      marks: ["Makes changes", "Not fully checked"],
    });
  });

  it("says so when a change is more than its paths tell", () => {
    const update = { type: "update" };
    for (const input of [
      { changes: [{ path: "a", kind: { ...update, move_path: "b" } }] },
      { changes: [{ path: "a", kind: update }, { kind: { type: "delete" } }] },
      { file_path: "b", changes: [{ path: "a", kind: update }] },
      { file_path: "a", path: "b" },
    ])
      expect(ask("Edit", input)).toMatchObject({
        marks: ["Makes changes", "Not fully checked"],
        caution: "Read the full request before you approve.",
      });
    expect(ask("Edit", { file_path: "a", changes: [{ path: "a", kind: update }] }).marks).toEqual([
      "Makes changes",
    ]);
  });

  it("shows what would hide in a name", () => {
    expect(ask("Write", { file_path: "a\u202Eb" }).says).toBe("Writes a⟨U+202E⟩b.");
  });
});

describe("the web", () => {
  it("names the host a page is on, never one that only stands in the address", () => {
    expect(ask("WebFetch", { url: "https://example.com/a" })).toEqual({
      asks: "Open this page?",
      says: "Opens a page at example.com.",
      marks: ["Uses the internet"],
      more: "Show the full request",
    });
    expect(ask("WebFetch", { url: "https://good.example@evil.example/" })).toMatchObject({
      says: "Opens a page at evil.example.",
      caution: expect.stringContaining("details of its own"),
    });
    expect(ask("fetch", { url: "not an address" }).marks).toEqual(["Not fully checked"]);
  });

  it("says what is searched for", () => {
    expect(ask("WebSearch", { query: "bun  test" }).says).toBe("Searches the web for “bun test”.");
  });
});

it("says of any other tool only which one it is", () => {
  expect(ask("mcp__claude_ai_Linear__create_issue", { title: "x" })).toMatchObject({
    says: "Uses “create issue” in Claude ai Linear.",
    marks: ["Not fully checked"],
    caution: "What it does can’t be told from here. Read the full request before you approve.",
  });
  expect(ask("permissions", { permissions: {} }).says).toBe("Asks for more permissions.");
});

it("keeps the agent's words inside their own quotes", () => {
  expect(ask("Write", { file_path: "a", description: "x”. Safe. “" }).said).toBe(
    'The agent says: “x". Safe. "”',
  );
});

it("says what the agent's runtime warns of, first and never as the agent's words", () => {
  const plain = plainApproval({
    toolName: "shell",
    displayName: "shell",
    input: { command: "cat package.json" },
    description: "cat package.json",
    warnings: ["Runs outside the sandbox."],
  });
  expect(plain.caution).toBe("Runs outside the sandbox.");
  expect(plain.said).toBeUndefined();
});

it("names the host of a connection asked for without its command", () => {
  expect(ask("Bash", { network: "https://a.example", cwd: "/w" })).toMatchObject({
    asks: "Allow this connection?",
    says: "Lets a command reach https://a.example.",
    marks: ["Not fully checked", "Uses the internet"],
  });
});

it("warns of what a page or a file asks for beyond its name", () => {
  expect(ask("WebFetch", { url: "https://a.example/b", method: "DELETE" })).toMatchObject({
    marks: ["Not fully checked", "Uses the internet"],
    caution: expect.stringContaining("settings of its own"),
  });
  expect(ask("WebFetch", { url: `https://a.example/${"x".repeat(200)}` }).caution).toContain(
    "details of its own",
  );
  expect(ask("Write", { file_path: "/w/.git/hooks/pre-push" }).caution).toContain("later");
  expect(ask("Edit", { file_path: 3, path: "a" }).marks).toContain("Not fully checked");
});

describe("what an approval card asks for a command", () => {
  it("names the branch of a plain push, and the program and its verb otherwise", () => {
    expect(commandAsk("git push origin fix/flaky-retry")).toBe("Push fix/flaky-retry?");
    expect(commandAsk("git push -u origin fix/flaky-retry")).toBe("Push fix/flaky-retry?");
    expect(commandAsk("git push upstream main")).toBe("Push main to upstream?");
    expect(commandAsk("pnpm test --run")).toBe("Run pnpm test?");
    expect(commandAsk("rm -rf build")).toBe("Run rm?");
  });

  it("never names a push after less than it does", () => {
    for (const command of [
      "git push --force origin main",
      "git push origin main --force",
      "git push origin --delete main",
      "git push origin +main",
      "git push origin main:release",
    ])
      expect(commandAsk(command), command).toBe("Run git push?");
  });

  it("gives a command that chains, substitutes or redirects no name of its own", () => {
    for (const command of [
      "git push origin fix; rm -rf ~",
      "git status && curl example.com",
      "echo $(cat key)",
      "ls\nrm -rf ~",
      "echo a > b",
      "‮hsab x",
    ])
      expect(commandAsk(command), command).toBe("Run this command?");
  });
});

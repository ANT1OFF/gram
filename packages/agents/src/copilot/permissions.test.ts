import type { PermissionRequest } from "@microsoft/copilot-sdk";
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { autoAnswer, cardOf, landsInside } from "./permissions.ts";

let base = "";
afterEach(() => rmSync(base, { recursive: true, force: true }));

/** A repository and a folder beside it that holds a secret. */
const world = () => {
  base = mkdtempSync(join(tmpdir(), "gram-copilot-perm-"));
  const repo = join(base, "repo");
  const outside = join(base, "outside");
  mkdirSync(join(repo, "src"), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(outside, "secret.txt"), "secret");
  writeFileSync(join(repo, "src", "a.ts"), "a");
  return { repo, outside };
};

const read = (path: string) => ({ kind: "read", path, intention: "Look" }) as PermissionRequest;
const write = (fileName: string, extra: Record<string, unknown> = {}) =>
  ({
    kind: "write",
    fileName,
    diff: "+x",
    intention: "Edit",
    canOfferSessionApproval: true,
    ...extra,
  }) as PermissionRequest;

describe("Gram's own answers inside the thread's folders", () => {
  it("approves reads and, in Accept edits, writes that really are inside", () => {
    const { repo } = world();
    expect(autoAnswer(read(join(repo, "src/a.ts")), "default", undefined, [repo])).toEqual({
      kind: "approve-once",
    });
    expect(autoAnswer(write(join(repo, "src/new.ts")), "acceptEdits", undefined, [repo])).toEqual({
      kind: "approve-once",
    });
    expect(
      autoAnswer(write(join(repo, "src/new.ts")), "default", undefined, [repo]),
    ).toBeUndefined();
  });

  it("asks about a path that leads outside through a committed link", () => {
    const { repo, outside } = world();
    symlinkSync(outside, join(repo, "link-out"));
    expect(
      autoAnswer(read(join(repo, "link-out/secret.txt")), "default", undefined, [repo]),
    ).toBeUndefined();
    expect(
      autoAnswer(write(join(repo, "link-out/new.txt")), "acceptEdits", undefined, [repo]),
    ).toBeUndefined();
  });

  it("asks about a link made during the session, and about a parent folder that is a link", () => {
    const { repo, outside } = world();
    expect(landsInside(join(repo, "later/secret.txt"), [repo])).toBe(true);
    symlinkSync(outside, join(repo, "later"));
    expect(landsInside(join(repo, "later/secret.txt"), [repo])).toBe(false);
    symlinkSync(join(outside, "secret.txt"), join(repo, "src/a-link.ts"));
    expect(
      autoAnswer(read(join(repo, "src/a-link.ts")), "default", undefined, [repo]),
    ).toBeUndefined();
    mkdirSync(join(outside, "deep"));
    symlinkSync(join(outside, "deep"), join(repo, "src/deep"));
    expect(
      autoAnswer(write(join(repo, "src/deep/x/y.ts")), "acceptEdits", undefined, [repo]),
    ).toBeUndefined();
  });

  it("asks about a file with another hard link, which may sit outside the folder", () => {
    const { repo, outside } = world();
    linkSync(join(outside, "secret.txt"), join(repo, "hard.txt"));
    expect(autoAnswer(read(join(repo, "hard.txt")), "default", undefined, [repo])).toBeUndefined();
    expect(
      autoAnswer(write(join(repo, "hard.txt")), "acceptEdits", undefined, [repo]),
    ).toBeUndefined();
  });

  it("follows a thread folder that is itself a link, and asks about `..` or a moved file landing outside", () => {
    const { repo, outside } = world();
    const viaLink = join(base, "repo-link");
    symlinkSync(repo, viaLink);
    expect(autoAnswer(read(join(repo, "src/a.ts")), "default", undefined, [viaLink])).toEqual({
      kind: "approve-once",
    });
    expect(
      autoAnswer(read(`${repo}/../outside/secret.txt`), "default", undefined, [repo]),
    ).toBeUndefined();
    const moved = write(join(repo, "src/a.ts"), {
      fileEdits: [
        { before: { path: join(repo, "src/a.ts") }, after: { path: join(outside, "a.ts") } },
      ],
    });
    expect(autoAnswer(moved, "acceptEdits", undefined, [repo])).toBeUndefined();
  });
});

describe("Copilot's cards", () => {
  it("offers reads and writes once only: the runtime's session yes for them covers every path", () => {
    expect(cardOf(read("/x")).scopes).toEqual(["once"]);
    expect(cardOf(write("/x")).scopes).toEqual(["once"]);
  });

  it("shows what a request of a kind Gram doesn't name asks for", () => {
    const card = cardOf({
      kind: "custom-tool",
      toolName: "run_dynamic_workflow",
      args: { step: "rm -rf" },
    } as unknown as PermissionRequest);
    expect(card).toEqual({
      toolName: "custom-tool",
      input: { toolName: "run_dynamic_workflow", args: { step: "rm -rf" } },
      scopes: ["once"],
    });
  });

  it("asks, once only and in every mode, about what an organisation's policy keeps for a person", () => {
    const { repo } = world();
    const managed = {
      ...read(join(repo, "src/a.ts")),
      managedApprovalRequired: true,
    } as PermissionRequest;
    expect(autoAnswer(managed, "default", undefined, [repo])).toBeUndefined();
    expect(autoAnswer(managed, "bypassPermissions", undefined, [repo])).toBeUndefined();
    const shell = {
      kind: "shell",
      fullCommandText: "ls",
      intention: "List",
      commands: [{ identifier: "ls", readOnly: true }],
      canOfferSessionApproval: true,
      hasWriteFileRedirection: false,
      possiblePaths: [],
      possibleUrls: [],
      managedApprovalRequired: true,
    } as unknown as PermissionRequest;
    expect(cardOf(shell).scopes).toEqual(["once"]);
    expect(cardOf(shell).description).toBe("List");
    expect(cardOf(shell).warnings).toEqual([expect.stringContaining("organisation")]);
    // First, so a long warning after it can't push it off a card that keeps only so much.
    const warned = { ...shell, warning: "Detaches" } as unknown as PermissionRequest;
    expect(cardOf(warned).warnings).toEqual([expect.stringContaining("organisation"), "Detaches"]);
  });

  it("says when a command would leave the sandbox, and the runtime's warning", () => {
    const card = cardOf({
      kind: "shell",
      fullCommandText: "nohup server &",
      intention: "Start the server",
      warning: "Detaches from the session",
      requestSandboxBypass: true,
      requestSandboxBypassReason: "It detaches.",
      commands: [{ identifier: "nohup", readOnly: false }],
      canOfferSessionApproval: false,
      hasWriteFileRedirection: false,
      possiblePaths: [],
      possibleUrls: [],
    } as unknown as PermissionRequest);
    expect(card.description).toBe("Start the server\nIt detaches.");
    expect(card.warnings).toEqual(["Runs outside the sandbox.", "Detaches from the session"]);
  });
});

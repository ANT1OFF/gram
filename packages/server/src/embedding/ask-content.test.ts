import { describe, expect, it } from "vitest";
import type { PendingRequest, RequestId } from "@gram/contracts";
import { ASK_PLAN_MAX_CHARS, askContent } from "./ask-content.ts";
import {
  ASK_OPTION_LABEL_MAX_CHARS,
  ASK_QUESTION_MAX_CHARS,
  ASK_QUESTIONS_MAX,
} from "./ask-limits.ts";

const id = "req-1" as RequestId;
const question = {
  question: "Which close should the comparison run on?",
  header: "Close",
  options: [
    { label: "October", description: "The last full close.", preview: "never sent" },
    { label: "Both", description: "" },
  ],
  multiSelect: false,
};
const asking = (questions: ReadonlyArray<typeof question>): PendingRequest => ({
  kind: "question",
  id,
  questions,
});

const asks = (toolName: string, input: Record<string, unknown>, warnings: string[] = []) =>
  askContent({
    kind: "approval",
    id,
    toolName,
    displayName: toolName,
    input,
    warnings,
    suggestions: [],
  });

const warned = (length: number) =>
  askContent({
    kind: "approval",
    id,
    toolName: "Bash",
    displayName: "Bash",
    input: { command: "ls" },
    warnings: ["w".repeat(length)],
    suggestions: [],
  }).warning;

describe("what an ask's opening carries for a receiver to answer it", () => {
  it("carries a question's text, choices and whether several may be picked, never a preview", () => {
    expect(askContent(asking([question]))).toEqual({
      questions: [
        {
          question: question.question,
          header: "Close",
          options: [{ label: "October", description: "The last full close." }, { label: "Both" }],
          multiSelect: false,
        },
      ],
    });
  });

  it("carries none of a question ask that doesn't fit whole, since an answer is keyed by its text", () => {
    const long = "q".repeat(ASK_QUESTION_MAX_CHARS + 1);
    expect(askContent(asking([{ ...question, question: long }]))).toEqual({});
    expect(
      askContent(
        asking([
          {
            ...question,
            options: [{ label: "l".repeat(ASK_OPTION_LABEL_MAX_CHARS + 1), description: "" }],
          },
        ]),
      ),
    ).toEqual({});
    expect(
      askContent(asking(Array.from({ length: ASK_QUESTIONS_MAX + 1 }, () => question))),
    ).toEqual({});
    expect(askContent(asking([]))).toEqual({});
  });

  it("carries a plan, cut and marked when it is long", () => {
    expect(askContent({ kind: "plan", id, plan: "1. Do it." })).toEqual({ plan: "1. Do it." });
    const cut = askContent({ kind: "plan", id, plan: "p".repeat(ASK_PLAN_MAX_CHARS + 5) });
    expect(cut.plan).toHaveLength(ASK_PLAN_MAX_CHARS);
    expect(cut.planTruncated).toBe(true);
  });

  it("carries an approval's exact command, the model's words for it and why it asks", () => {
    const approval = {
      kind: "approval" as const,
      id,
      toolName: "Bash",
      displayName: "Bash",
      input: { command: "bun run export --dry" },
      description: " Check the export before switching it ",
      decisionReason: "Bash commands ask first in this workspace",
      suggestions: [],
    };
    expect(askContent(approval)).toEqual({
      command: "bun run export --dry",
      description: "Check the export before switching it",
      reason: "Bash commands ask first in this workspace",
    });
    // A call with no command, and no words of its own, carries nothing.
    expect(askContent({ ...approval, warnings: ["Runs outside the sandbox."] })).toMatchObject({
      reason: "Bash commands ask first in this workspace",
      warning: "Runs outside the sandbox.",
    });
    expect(
      askContent({
        ...approval,
        input: { ...approval.input, network: "https://example.invalid" },
        warnings: ['Lets it change "/etc".'],
      }).warning,
    ).toBe('It asks to reach https://example.invalid. Lets it change "/etc".');
    // With no Allow to give, no command is sent, so a receiver offers none and opens the thread.
    const withheld = askContent({ ...approval, allowWithheld: "It can't be named." });
    expect(withheld.warning).toBe("It can't be named.");
    expect(withheld).not.toHaveProperty("command");
    expect(askContent({ ...approval, blockedPath: "/srv" }).warning).toBe(
      "Outside the workspace: /srv.",
    );
    expect(
      askContent({ ...approval, toolName: "mcp__chain__pay", input: { network: "testnet" } }),
    ).not.toHaveProperty("warning");
    const { decisionReason: _reason, ...unexplained } = approval;
    expect(askContent({ ...unexplained, input: { file_path: "a.ts" }, description: "" })).toEqual(
      {},
    );
    // A hidden character in a command is shown, never passed on unseen.
    expect(askContent({ ...approval, input: { command: "ls\u202e" } }).command).not.toContain(
      "\u202e",
    );
    expect(
      askContent({ ...approval, input: { command: "c".repeat(20_000) } }).command,
    ).toHaveLength(10_000);
  });

  it("says how a command runs, and takes no other tool's argument for one", () => {
    expect(asks("Bash", { command: "ls", dangerouslyDisableSandbox: true })).toEqual({
      command: "ls",
      warning: "It runs outside the sandbox.",
    });
    expect(asks("Bash", { command: "ls", env: { A: "1" } }).warning).toBe(
      "It comes with settings of its own.",
    );
    expect(asks("Bash", { command: "ls", timeout: 5, run_in_background: true })).toEqual({
      command: "ls",
    });
    expect(asks("mcp__box__exec", { command: "ls", host: "prod" })).toEqual({});
  });

  it("says that a warning is cut, and only when it is", () => {
    expect(warned(1000)).toBe("w".repeat(1000));
    expect(warned(1001)).toHaveLength(1000);
    expect(warned(1001)).toMatch(/w… This warning is cut\. Read the rest in the thread\.$/);
  });
});

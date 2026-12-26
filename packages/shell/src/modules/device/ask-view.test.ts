import { displayCommand } from "@gram/contracts";
import { expect, it } from "vitest";
import { askView } from "./ask-view.ts";

it("names every app a task asks for, and says how long the yes lasts", () => {
  const { heading, notable, target, warnings } = askView({
    machine: "this Mac",
    local: (ms) => `T+${ms / 60_000}`,
    request: {
      approval: {
        origin: "https://gram.example.com",
        workspace: "Platform",
        requestId: "r1",
        kind: "app",
        folder: "",
        target: '["com.apple.iWork.Numbers","com.apple.mail"]',
        command: "",
        timeoutMs: 7_200_000,
      },
      hash: "h",
      folderLabel: "Numbers, Mail",
      display: displayCommand("Numbers (com.apple.iWork.Numbers), Mail (com.apple.mail)"),
      use: { apps: 2, until: 7_200_000, task: true, commands: ["Mail"] },
      thread: { id: "t1", title: "Send the budget" },
      actorName: "Ada",
      othersWrote: false,
      grantIssuedAt: 0,
    },
  });
  expect(heading).toBe("Use 2 apps");
  expect(warnings).toEqual([
    "Mail can run any command as you. Nothing asks about each one, and Stop doesn't end what it started.",
  ]);
  expect(target.pieces).toEqual([
    { kind: "text", text: "Numbers (com.apple.iWork.Numbers), Mail (com.apple.mail)" },
  ]);
  expect(notable).toEqual([
    "Sees these apps' windows, and clicks and types in them as you",
    "Can take what one of them shows into another",
    "Until its task is done, T+120 at the latest, or until you press Stop or lock this Mac",
  ]);
});

it("says which app, what it can do there and until when", () => {
  const view = askView({
    machine: "this Mac",
    local: (ms) => `T+${ms / 60_000}`,
    request: {
      approval: {
        origin: "https://gram.example.com",
        workspace: "Platform",
        requestId: "r1",
        kind: "app",
        folder: "",
        target: "com.apple.iWork.Numbers",
        command: "",
        timeoutMs: 600_000,
      },
      hash: "h",
      folderLabel: "Numbers",
      display: displayCommand("Numbers (com.apple.iWork.Numbers)"),
      thread: { id: "t1", title: "Fill in the budget" },
      actorName: "Ada",
      othersWrote: false,
      grantIssuedAt: 0,
    },
  });
  expect(view).toMatchObject({
    heading: "Use an app",
    folderPath: "",
    target: { pieces: [{ kind: "text", text: "Numbers (com.apple.iWork.Numbers)" }] },
    facts: [],
    notable: [
      "Sees this app's windows, and clicks and types in them as you",
      "Until T+10, or until you press Stop",
    ],
    allowLabel: "Allow",
    refuseLabel: "Don't allow",
  });
});

import { displayCommand } from "@gram/contracts";
import { expect, it } from "vitest";
import { askView } from "./ask-view.ts";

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

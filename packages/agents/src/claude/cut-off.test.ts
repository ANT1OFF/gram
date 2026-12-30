import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@gram/contracts/core";
import { withInterruptNote } from "./cut-off.ts";

describe("an interrupting steer's note", () => {
  it("puts an interrupt another thread sent down to that thread, not the user", () => {
    const { text } = withInterruptNote({
      text: "new facts",
      origin: {
        threadId: ThreadId.make("orchestrator-1"),
        title: "Orchestrator · Repo",
        depth: 1,
        role: "orchestrator",
        mode: "interrupt",
      },
    });
    expect(text).toContain('Sent by the orchestrator "Orchestrator · Repo"');
    expect(text).not.toContain("by the user");
  });

  it("never reads as a refusal of the call it cut off", () => {
    const { text } = withInterruptNote({ text: "one more thing" });
    expect(text).toMatch(/^one more thing\n\n\(Sent by the user to interrupt you/);
    expect(text).toContain("nothing was refused");
  });
});

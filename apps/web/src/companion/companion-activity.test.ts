import type { GramUIMessage } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import { activityLine, activitySteps } from "./companion-activity";

const call = (id: string, state: "input-available" | "output-available" | "output-error") =>
  ({
    type: "dynamic-tool",
    toolName: "Bash",
    toolCallId: id,
    state,
    input: { command: "bun test", description: `Run ${id}` },
    ...(state === "output-available" ? { output: "ok" } : {}),
    ...(state === "output-error" ? { errorText: "exit 1" } : {}),
  }) as GramUIMessage["parts"][number];

const message = (
  id: string,
  role: "user" | "assistant",
  parts: GramUIMessage["parts"],
): GramUIMessage => ({ id, role, parts });

describe("the companion's activity", () => {
  it("lists the calls since the person last spoke, with how each stands", () => {
    const steps = activitySteps([
      message("a", "assistant", [call("old", "output-available")]),
      message("u", "user", [{ type: "text", text: "Go" }]),
      message("b", "assistant", [call("one", "output-available"), call("two", "output-error")]),
      message("c", "assistant", [call("three", "input-available")]),
    ]);
    expect(steps.map((step) => [step.id, step.tone])).toEqual([
      ["one", "done"],
      ["two", "failed"],
      ["three", "running"],
    ]);
    expect(activityLine(steps, [])).toBe("Run three");
  });

  it("keeps the newest steps when there are more than it shows", () => {
    const parts = Array.from({ length: 5 }, (_, i) => call(`s${i}`, "output-available"));
    expect(activitySteps([message("a", "assistant", parts)], 2).map((step) => step.id)).toEqual([
      "s3",
      "s4",
    ]);
  });
});

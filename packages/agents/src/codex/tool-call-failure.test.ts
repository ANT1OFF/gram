import { expect, it } from "vitest";
import { toolCallFailure } from "./tool-call-failure.ts";

it("says why a tool call failed: Codex's own error, else what the server answered", () => {
  const content = [
    { type: "text", text: "A person rejected this call." },
    { type: "image", data: "" },
    { type: "text", text: "Ask them first." },
  ];
  expect(toolCallFailure({ error: null, result: { content } })).toBe(
    "A person rejected this call.\nAsk them first.",
  );
  expect(toolCallFailure({ error: { message: "The server is gone" }, result: { content } })).toBe(
    "The server is gone",
  );
  expect(toolCallFailure({ error: null, result: null })).toBe("The tool call failed");
  expect(toolCallFailure({ error: null, result: { content: [] } })).toBe("The tool call failed");
});

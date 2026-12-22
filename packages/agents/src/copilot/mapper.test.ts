import { MESSAGE_USER, type MessageId, type RequestId } from "@gram/contracts";
import type { SessionEvent } from "@microsoft/copilot-sdk";
import { describe, expect, it } from "vitest";

import { copilotToolName, makeCopilotMapper } from "./mapper.ts";
import { approvalOf } from "./permissions.ts";

const started = (data: object): SessionEvent =>
  ({ type: "tool.execution_start", data }) as unknown as SessionEvent;
const SENDS = {
  toolCallId: "c1",
  toolName: "gram-message_user",
  mcpServerName: "gram",
  mcpToolName: "message_user",
  arguments: { text: "Twelve." },
};
const mapper = () => makeCopilotMapper({ sessionId: "s", newMessageId: () => "m1" as MessageId });
const inputs = (events: ReturnType<ReturnType<typeof mapper>["event"]>) =>
  events.flatMap((event) =>
    event.type === "chunk" && event.chunk.type === "tool-input-available"
      ? [{ name: event.chunk.toolName, input: event.chunk.input }]
      : [],
  );

describe("a Copilot call of an MCP tool", () => {
  it("is named as every agent's are", () => {
    expect(inputs(mapper().event(started(SENDS)))).toEqual([
      { name: MESSAGE_USER, input: { text: "Twelve." } },
    ]);
    expect(copilotToolName({ toolName: "bash" })).toBe("bash");
    expect(copilotToolName({ ...SENDS, mcpServerName: "Gram", mcpConfigServerName: "gram" })).toBe(
      MESSAGE_USER,
    );
  });

  it("keeps its name and input where an approval showed it first", () => {
    const request = approvalOf("r1" as RequestId, {
      kind: "mcp",
      toolCallId: "c1",
      serverName: "gram",
      toolName: "message_user",
      toolTitle: "Message",
      args: { text: "Twelve." },
      readOnly: false,
    });
    const own = mapper();
    expect(inputs(own.approval(request))).toEqual([
      { name: MESSAGE_USER, input: { text: "Twelve." } },
    ]);
    expect(inputs(own.event(started(SENDS)))).toEqual([]);
  });
});

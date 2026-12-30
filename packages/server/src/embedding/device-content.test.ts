import type { ApprovalRequest, RequestId } from "@gram/contracts";
import { expect, it } from "vitest";
import { askContent, deviceContent } from "./ask-content.ts";

const request = (input: Record<string, unknown>, more: Partial<ApprovalRequest> = {}) =>
  ({
    kind: "approval",
    id: "a1" as RequestId,
    toolName: "mcp__gram__device_run",
    displayName: "Run a command",
    input,
    description: "To check",
    allowWithheld: "Allow it on your Mac.",
    onDevice: { requestId: "r1", place: true, person: "ada", machine: "Mac" },
    suggestions: [],
    ...more,
  }) as ApprovalRequest;

it("is for the person whose computer it is, and offers no command to say yes to", () => {
  const ask = request({ command: "echo a\u202eb", folder: "site" });
  expect(deviceContent(ask)).toEqual({
    title: "Run a command on your Mac",
    assignees: [{ kind: "person", id: "ada" }],
    device: {
      requestId: "r1",
      place: true,
      machine: "Mac",
      target: expect.any(String),
      folder: "site",
    },
  });
  const onDevice = { requestId: "r1", place: true, person: "ada", machine: "Mac", name: "Studio" };
  expect(deviceContent(request({}, { onDevice } as Partial<ApprovalRequest>))).toMatchObject({
    title: "Run a command on your Mac",
    device: { name: "Studio" },
  });
  expect(JSON.stringify(deviceContent(ask))).not.toContain("\u202e");
  expect(askContent(ask)).not.toHaveProperty("command");
});

it("names the file or the apps where there is no command, and says nothing of another card", () => {
  expect(deviceContent(request({ path: "README.md" }))).toMatchObject({
    device: { target: "README.md" },
  });
  expect(deviceContent(request({ apps: "Numbers, Mail" }))).toMatchObject({
    device: { target: "Numbers, Mail" },
  });
  const { onDevice: _none, ...plain } = request({ command: "ls" });
  expect(deviceContent(plain)).toEqual({});
});

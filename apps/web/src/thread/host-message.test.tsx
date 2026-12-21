// @vitest-environment happy-dom
import type { GramUIMessage, ThreadId } from "@gram/contracts";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { useEmbedShell } from "@/embed/store";
import type { ShellSentMessages } from "@/embed/contract";
import { DISCOVER_MESSAGE } from "@/orchestration/board-model";
import { renderWithRouter } from "@/panels/test-utils";

import { MessageBlock } from "./message-block";

const read: ShellSentMessages["read"] = (text) => {
  if (text.startsWith("[slack] ")) return { label: "From Slack", text: text.slice(8) };
  if (text.startsWith("[check] "))
    return { label: "Scheduled check", text: text.slice(8), folded: true };
  return undefined;
};

const show = (
  text: string,
  sentMessages: ShellSentMessages | undefined,
  metadata?: GramUIMessage["metadata"],
) => {
  useEmbedShell.setState({ sentMessages });
  const message: GramUIMessage = {
    id: "m1",
    role: "user",
    parts: [{ type: "text", text }],
    ...(metadata && { metadata }),
  };
  renderWithRouter(
    <MessageBlock
      threadId={"t-host" as ThreadId}
      message={message}
      streamingIds={new Set()}
      subagents={new Map()}
      subagentUsage={new Map()}
    />,
    {},
  );
};

afterEach(() => {
  cleanup();
  useEmbedShell.setState({ sentMessages: undefined });
});

it("shows where a message came from, without the mark it was sent with", async () => {
  show("[slack] Is it out?", { read });
  expect((await screen.findByTestId("message-user")).textContent).toContain("Is it out?");
  expect(screen.getByTestId("host-message-label").textContent).toBe("From Slack");
  expect(screen.queryByText(/\[slack\]/)).toBeNull();
});

it("folds what the app sent itself to one line that opens", async () => {
  show("[check] Look at the release.", { read });
  const line = await screen.findByText("Scheduled check");
  const fold = screen.getByTestId<HTMLDetailsElement>("host-message-folded");
  expect(fold.open).toBe(false);
  expect(screen.queryByTestId("message-user")).toBeNull();
  await userEvent.click(line);
  expect(fold.open).toBe(true);
  expect(fold.textContent).toContain("Look at the release.");
});

it("says how a folded message was delivered", async () => {
  show("[check] Look at the release.", { read }, { delivery: "steer" });
  await screen.findByText("Scheduled check");
  expect(screen.getByTestId("message-delivery").dataset["delivery"]).toBe("steer");
});

it("says where a board request came from, and drops the mark from what was sent", async () => {
  show("[slack] " + DISCOVER_MESSAGE, {
    read: (text) =>
      text.startsWith("[slack] ") ? { label: "From Slack", text: text.slice(8) } : undefined,
  });
  await userEvent.click(await screen.findByRole("button", { name: "What was sent" }));
  expect(screen.getByTestId("host-message-label").textContent).toBe("From Slack");
  expect(screen.getByTestId("board-request-sent").textContent).toBe(DISCOVER_MESSAGE);
});

it("shows a message as it was sent when the app fails to read it", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  show("Is it out?", {
    read: () => {
      throw new Error("broken");
    },
  });
  expect((await screen.findByTestId("message-user")).textContent).toContain("Is it out?");
  expect(logged).toHaveBeenCalled();
  logged.mockRestore();
});

it("leaves every other message, and every message without a host, as it was sent", async () => {
  show("Is it out?", { read });
  expect((await screen.findByTestId("message-user")).textContent).toContain("Is it out?");
  expect(screen.queryByTestId("host-message-label")).toBeNull();
  cleanup();
  show("[slack] Is it out?", undefined);
  expect((await screen.findByTestId("message-user")).textContent).toContain("[slack] Is it out?");
});

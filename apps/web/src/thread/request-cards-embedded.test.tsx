// @vitest-environment happy-dom
import type { PendingRequest, RequestId, ThreadId } from "@gram/contracts";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ApiProvider } from "@/api/context";
import type { Api } from "@/api/types";
import { EMPTY_SHELL, useEmbedShell } from "@/embed/store";
import { installKeyboard } from "@/keyboard/registry";

import { ApprovalCard } from "./request-cards";

const T = "t1" as ThreadId;

const fakeApi = () => {
  const respond = vi.fn(async () => {});
  return { api: { respond } as unknown as Api, respond };
};

const approval: Extract<PendingRequest, { kind: "approval" }> = {
  kind: "approval",
  id: "r1" as RequestId,
  toolName: "Bash",
  displayName: "Bash",
  input: { command: "git push origin main" },
  suggestions: [
    {
      type: "addRules",
      rules: [{ toolName: "Bash" }],
      behavior: "allow",
      destination: "localSettings",
    },
  ],
};

let uninstall: () => void;
beforeEach(() => {
  uninstall = installKeyboard();
});
afterEach(() => {
  cleanup();
  uninstall();
});

it("an approval card takes an embedding app's words and keys, which go to a button and answer nothing alone", async () => {
  useEmbedShell.setState({
    ...EMPTY_SHELL,
    approvals: {
      allow: { label: "Approve", done: "Approved", keys: "a" },
      deny: { label: "Reject", done: "Rejected", keys: "r" },
    },
  });
  try {
    const { api, respond } = fakeApi();
    render(
      <ApiProvider api={api}>
        <ApprovalCard threadId={T} request={approval} active />
      </ApiProvider>,
    );
    const allow = screen.getByTestId("approval-allow");
    const deny = screen.getByTestId("approval-deny");
    expect(allow.textContent).toBe("Approve A");
    expect(deny.textContent).toBe("Reject R");
    expect(screen.queryByTestId("approval-always")).toBeNull();
    fireEvent.keyDown(document.body, { key: "r" });
    expect(document.activeElement).toBe(deny);
    fireEvent.keyDown(document.body, { key: "a" });
    expect(document.activeElement).toBe(allow);
    for (const key of ["1", "2", "3"]) fireEvent.keyDown(document.body, { key });
    expect(screen.queryByTestId("approval-always-rules")).toBeNull();
    expect(respond).not.toHaveBeenCalled();
    fireEvent.click(allow);
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith(T, approval.id, {
        kind: "approval",
        decision: "allow",
        scope: "once",
      }),
    );
  } finally {
    useEmbedShell.setState(EMPTY_SHELL);
  }
});

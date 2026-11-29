// @vitest-environment happy-dom
import type { ThreadError, ThreadId, TurnId } from "@gram/contracts";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { renderWithRouter } from "@/panels/test-utils";
import { useThreadsStore } from "@/stores/threads";

import { AgentErrorCard } from "./agent-error-card";

// A turn the deployment's spend cap refused (HTTP 402) is shown as that: its title, the cap's own
// words and the deployment's Raise cap link. Never a sign-in, and no Retry, which would only be
// refused the same way.

const E = "t-capped" as ThreadId;
const url = "https://portal.example/runs?thread=t-capped";
const capped: ThreadError = {
  kind: "costGuard",
  httpStatus: 402,
  retryable: false,
  text: "Spend cap reached: Paused at its spend cap ($25.02 of $25.00).",
  turnId: "turn-1" as TurnId,
  at: 7,
  action: { label: "Raise cap", url },
};

afterEach(cleanup);

describe("a turn stopped by a spend cap", () => {
  it("is titled as one and links where to raise it, offering no retry or sign-in", () => {
    useThreadsStore.setState({
      byId: {
        [E]: {
          status: "error",
          thread: { id: E, lastError: capped, checkout: { kind: "main", path: "/r" } },
        },
      },
    } as never);
    renderWithRouter(<AgentErrorCard threadId={E} error={capped} />, {});
    expect(screen.getByTestId("agent-error-title").textContent).toBe("Spend cap reached");
    expect(screen.getByTestId("agent-error").textContent).toContain("$25.02 of $25.00");
    const raise = screen.getByTestId("agent-error-action");
    expect(raise.textContent).toBe("Raise cap");
    expect(raise.getAttribute("href")).toBe(url);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByText(/sign in/i)).toBeNull();
  });
});

// @vitest-environment happy-dom
import type { ThreadError, ThreadId, TurnId } from "@gram/contracts";
import { act, cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { renderWithRouter } from "@/panels/test-utils";
import { useThreadsStore } from "@/stores/threads";

import { AgentErrorCard } from "./agent-error-card";

const T = "t-archived" as ThreadId;
const lost: ThreadError = {
  kind: "unknown",
  retryable: true,
  text: "The turn failed: that machine is offline.",
  turnId: "turn-1" as TurnId,
  at: 7,
  machineLost: { machine: "box" },
};
const stored = (parked: boolean) =>
  useThreadsStore.setState({
    byId: {
      [T]: {
        status: "error",
        thread: { id: T, lastError: lost, parked, checkout: { kind: "main", path: "/r" } },
      },
    },
  } as never);

afterEach(cleanup);

it("offers an archived worker Unarchive, and Resume worker once it is back", async () => {
  const park = vi.fn(async () => {});
  stored(true);
  renderWithRouter(<AgentErrorCard threadId={T} error={lost} />, { park });
  expect(screen.queryByRole("button", { name: "Resume worker" })).toBeNull();
  expect(screen.getByTestId("machine-lost").textContent).toContain("This thread is archived.");
  await userEvent.click(screen.getByRole("button", { name: "Unarchive" }));
  expect(park).toHaveBeenCalledExactlyOnceWith(T, false);
  act(() => stored(false));
  expect(screen.queryByRole("button", { name: "Unarchive" })).toBeNull();
  expect(screen.getByRole("button", { name: "Resume worker" })).toBeTruthy();
});

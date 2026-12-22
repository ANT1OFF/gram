// @vitest-environment happy-dom
import type { GramUIMessage, ThreadId } from "@gram/contracts";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { renderWithRouter } from "@/panels/test-utils";

import { DeliveryLine } from "./message-actions";
import { MessageBlock } from "./message-block";

afterEach(cleanup);

const steered = (unconfirmed?: true): GramUIMessage => ({
  id: "u1",
  role: "user",
  metadata: { delivery: "steer", ...(unconfirmed === undefined ? {} : { unconfirmed }) },
  parts: [{ type: "text", text: "skip e2e" }],
});

it("says a steer the agent never answered may not have reached it, rather than steered", () => {
  render(<DeliveryLine message={steered(true)} />);
  const mark = screen.getByTestId("message-delivery");
  expect(mark.textContent).toBe("May not have reached the agent");
  expect(mark.title).toMatch(/didn't send it again/);
  cleanup();
  render(<DeliveryLine message={steered()} />);
  expect(screen.getByTestId("message-delivery").textContent).toBe("Steered");
});

const fromThread = (unconfirmed?: true): GramUIMessage => ({
  ...steered(unconfirmed),
  parts: [
    { type: "text", text: "skip e2e" },
    {
      type: "data-thread-origin",
      id: "u1",
      data: { threadId: "t-worker" as ThreadId, title: "Fix login", depth: 2 },
    },
  ],
});

it.each([true, undefined] as const)(
  "marks another thread's message only when it may not have reached the agent (%s)",
  (unconfirmed) => {
    renderWithRouter(
      <MessageBlock
        threadId={"t1" as ThreadId}
        message={fromThread(unconfirmed)}
        streamingIds={new Set()}
        subagents={new Map()}
        subagentUsage={new Map()}
      />,
      {},
    );
    expect(screen.getByTestId("message-from-thread")).toBeTruthy();
    expect(screen.queryByTestId("message-delivery")?.textContent).toBe(
      unconfirmed && "May not have reached the agent",
    );
  },
);

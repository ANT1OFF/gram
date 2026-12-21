// @vitest-environment happy-dom
import type { GramUIMessage } from "@gram/contracts";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { DeliveryLine } from "./message-actions";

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

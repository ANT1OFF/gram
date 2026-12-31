// @vitest-environment happy-dom
import type { PendingRequest, RequestId, ThreadId } from "@gram/contracts";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiProvider } from "@/api/context";
import type { Api } from "@/api/types";

import { PlanCard } from "./request-cards";

const T = "t-plan" as ThreadId;

const plan: Extract<PendingRequest, { kind: "plan" }> = {
  kind: "plan",
  id: "r-plan" as RequestId,
  plan: "1. Write the file",
};

afterEach(cleanup);

const approving = () => {
  const respond = vi.fn(async () => {});
  render(
    <ApiProvider api={{ respond } as unknown as Api}>
      <PlanCard threadId={T} request={plan} />
    </ApiProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Approve…" }));
  return respond;
};

const offered = () => screen.getAllByRole("radio").map((radio) => radio.firstChild?.textContent);

describe("the plan card's modes", () => {
  it("offers every mode a plan can start in, and starts in the one picked", async () => {
    const respond = approving();
    expect(offered()).toEqual(["Allow edits", "Auto", "Ask", "Allow all"]);
    fireEvent.click(screen.getByRole("button", { name: "Start in Allow edits" }));
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith(T, "r-plan", {
        kind: "plan",
        decision: "approve",
        mode: "acceptEdits",
      }),
    );
  });
});

// @vitest-environment happy-dom
import type { PendingRequest, RequestId, ThreadId } from "@gram/contracts";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { ApiProvider } from "@/api/context";
import type { Api } from "@/api/types";

import { RequestCards } from "./request-cards";

afterEach(cleanup);

const approval = (id: string): PendingRequest => ({
  kind: "approval",
  id: id as RequestId,
  toolName: "Bash",
  displayName: "Bash",
  input: { command: "git push origin main" },
  suggestions: [],
});
const cards = (requests: readonly PendingRequest[]) => (
  <ApiProvider api={{} as Api}>
    <RequestCards threadId={"t1" as ThreadId} requests={requests} focused={false} />
  </ApiProvider>
);

it("says the newest request in a live region that was there before it, and says it once", () => {
  const { rerender } = render(cards([]));
  const region = screen.getByTestId("request-arrival");
  expect(region.getAttribute("aria-live")).toBe("polite");
  expect(region.textContent).toBe("");

  rerender(cards([approval("r1")]));
  const title = screen.getByTestId("approval-card").getAttribute("aria-label");
  expect(region.textContent).toBe(`Waiting for your approval. ${title}`);

  const words = region.firstChild;
  rerender(cards([approval("r1")]));
  expect(region.firstChild).toBe(words);

  // Another request for the same thing is news too.
  rerender(cards([approval("r1"), approval("r2")]));
  expect(region.firstChild).not.toBe(words);
});

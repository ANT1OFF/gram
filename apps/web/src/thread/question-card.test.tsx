// @vitest-environment happy-dom
import type { PendingRequest, RequestId, ThreadId } from "@gram/contracts";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiProvider } from "@/api/context";
import type { Api } from "@/api/types";

import { QuestionCard } from "./request-cards";

afterEach(cleanup);

describe("QuestionCard", () => {
  it("asks a question whose text an object already has as a key, such as constructor", async () => {
    const respond = vi.fn(async () => {});
    const request: Extract<PendingRequest, { kind: "question" }> = {
      kind: "question",
      id: "r1" as RequestId,
      questions: [{ question: "constructor", header: "Name", multiSelect: false, options: [] }],
    };
    render(
      <ApiProvider api={{ respond } as unknown as Api}>
        <QuestionCard threadId={"t1" as ThreadId} request={request} />
      </ApiProvider>,
    );
    fireEvent.change(screen.getByLabelText("Other answer: constructor"), {
      target: { value: "Ada" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith("t1", "r1", {
        kind: "question",
        answers: { constructor: ["Ada"] },
      }),
    );
  });
});

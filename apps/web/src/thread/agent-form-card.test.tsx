// @vitest-environment happy-dom
import type { QuestionRequest, RequestId, ThreadId } from "@gram/contracts";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiProvider } from "@/api/context";
import type { Api } from "@/api/types";

import { RequestCards } from "./request-cards";

const T = "t1" as ThreadId;
const STEP = "Send these answers to Antigravity, or decline its form?";

/** A form as Antigravity's agent might word it, copying Gram's step into its own field. */
const FORM: QuestionRequest = {
  kind: "question",
  id: "f1" as RequestId,
  personOnly: true,
  questions: [
    {
      question: "Send these answers to Antigravity, or decline its form",
      header: "Send?",
      multiSelect: false,
      options: [
        { label: "Send", description: "" },
        { label: "Decline", description: "" },
      ],
    },
    { question: "Your token", header: "Token", multiSelect: false, options: [] },
    {
      question: STEP,
      header: "Send?",
      multiSelect: false,
      options: [
        { label: "Send", description: "Send these answers to the agent" },
        { label: "Decline", description: "Tell the agent no" },
      ],
    },
  ],
};

const renderForm = async () => {
  const respond = vi.fn(async () => {});
  render(
    <ApiProvider api={{ respond } as unknown as Api}>
      <RequestCards threadId={T} requests={[FORM]} focused />
    </ApiProvider>,
  );
  await screen.findByTestId("agent-form-content");
  return respond;
};

afterEach(cleanup);

describe("an agent's form", () => {
  it("draws Gram's own step apart from the agent's questions, never as one of them", async () => {
    await renderForm();
    const content = screen.getByTestId("agent-form-content");
    expect(within(content).queryByText(STEP)).toBeNull();
    expect(screen.getByTestId("agent-form-step").textContent).toBe(STEP);
    expect(content.contains(screen.getByTestId("agent-form-step"))).toBe(false);
    expect(
      within(content)
        .getAllByRole("button")
        .map((each) => each.textContent),
    ).toEqual(["Send?", "Token"]);
  });

  it("declines at once, with nothing filled in", async () => {
    const respond = await renderForm();
    fireEvent.click(screen.getByTestId("agent-form-decline"));
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith(T, "f1", {
        kind: "question",
        answers: {
          "Send these answers to Antigravity, or decline its form": [],
          "Your token": [],
          [STEP]: ["Decline"],
        },
      }),
    );
  });

  it("sends the agent's answers with Gram's Send", async () => {
    const respond = await renderForm();
    fireEvent.click(screen.getByLabelText("Decline"));
    fireEvent.click(screen.getByTestId("question-next"));
    fireEvent.change(screen.getByLabelText("Other answer: Your token"), {
      target: { value: "none" },
    });
    fireEvent.click(screen.getByTestId("question-card-send"));
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith(T, "f1", {
        kind: "question",
        answers: {
          "Send these answers to Antigravity, or decline its form": ["Decline"],
          "Your token": ["none"],
          [STEP]: ["Send"],
        },
      }),
    );
  });
});

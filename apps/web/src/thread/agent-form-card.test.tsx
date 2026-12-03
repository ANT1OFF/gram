// @vitest-environment happy-dom
import type { QuestionRequest, RequestId, ThreadId } from "@gram/contracts";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiProvider } from "@/api/context";
import type { Api } from "@/api/types";
import { useThreadsStore } from "@/stores/threads";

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

const renderForm = async (
  request: QuestionRequest = FORM,
  respond: Api["respond"] = vi.fn(async () => {}),
) => {
  render(
    <ApiProvider api={{ respond } as unknown as Api}>
      <RequestCards threadId={T} requests={[request]} focused />
    </ApiProvider>,
  );
  await screen.findByTestId("agent-form-content");
  return respond;
};

const FIELDLESS: QuestionRequest = {
  kind: "question",
  id: "f2" as RequestId,
  personOnly: true,
  formMessage: "Deploy now?",
  questions: [
    {
      question: "Continue Antigravity's form, or decline it?",
      header: "Continue?",
      multiSelect: false,
      options: [
        { label: "Continue", description: "Tell the agent to go on" },
        { label: "Decline", description: "Tell the agent no" },
      ],
    },
  ],
};

afterEach(() => {
  cleanup();
  useThreadsStore.setState({ byId: {} });
});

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

  it("names the agent that wrote it", async () => {
    useThreadsStore.setState({
      byId: { [T]: { thread: { id: T, model: { agent: "antigravity" } } } } as never,
    });
    await renderForm();
    expect(screen.getByText("Antigravity asks you to fill in a form")).toBeTruthy();
  });

  it("draws a field-less form's message as the agent's, apart from Gram's step", async () => {
    await renderForm(FIELDLESS);
    const content = screen.getByTestId("agent-form-content");
    expect(within(content).getByTestId("agent-form-message").textContent).toBe("Deploy now?");
    expect(screen.getByTestId("agent-form-step").textContent).toBe(
      "Continue Antigravity's form, or decline it?",
    );
  });

  it("says why the form refused an answer", async () => {
    const refusal = { _tag: "InvalidState", message: "“count” takes a number from 1 to 3." };
    const respond = vi.fn(async () => {
      throw refusal;
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await renderForm(FIELDLESS, respond);
    fireEvent.click(screen.getByTestId("question-card-send"));
    expect((await screen.findByTestId("agent-form-refused")).textContent).toBe(refusal.message);
  });
});

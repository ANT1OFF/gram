// @vitest-environment happy-dom
import type { ThreadId, WorkspaceId } from "@gram/contracts";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { renderInRouter } from "@/panels/test-utils";

import { memoryAskOf } from "./ask-model";
import { resetDerivedAsks, useDerivedAsks } from "./needs-you-store";
import { OrchestratorQuestions } from "./orchestrator-questions";
import { LazyOrchestratorQuestions, questionCards } from "./orchestrator-questions-lazy";

const WORKSPACE = "ws-1" as WorkspaceId;
const ORCHESTRATOR = "t-o" as ThreadId;

afterEach(() => {
  cleanup();
  resetDerivedAsks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const asked = (...texts: string[]) =>
  useDerivedAsks.setState({
    asks: [
      {
        workspaceId: WORKSPACE,
        name: "api",
        orchestratorThreadId: ORCHESTRATOR,
        asks: texts.map((text, index) =>
          memoryAskOf(WORKSPACE, { id: `Q${index + 1}`, text } as never, ORCHESTRATOR),
        ),
      },
    ] as never,
  });

const card = () => screen.queryByTestId("orchestrator-question");

it("shows nothing without a question, and takes several in turn", async () => {
  const answerQuestion = vi.fn(async () => ({}) as never);
  await renderInRouter(<OrchestratorQuestions workspaceId={WORKSPACE} threadId={ORCHESTRATOR} />, {
    api: { answerQuestion },
  });
  expect(card()).toBeNull();
  asked("Which close?", "Which client?");
  await waitFor(() => expect(card()?.textContent).toContain("2 questions for you"));
  expect(card()?.textContent).toContain("Which close?");
  fireEvent.click(screen.getByRole("button", { name: "Next question" }));
  expect(card()?.textContent).toContain("Which client?");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "The new one" } });
  fireEvent.click(screen.getByTestId("question-send"));
  await waitFor(() =>
    expect(answerQuestion).toHaveBeenCalledWith(
      {
        workspaceId: WORKSPACE,
        questionId: "Q2",
        question: "Which client?",
        answer: "The new one",
      },
      {},
    ),
  );
  asked("Which close?");
  await waitFor(() => expect(card()?.textContent).toContain("Question for you"));
  expect(card()?.textContent).toContain("Which close?");
});

it("asks the desktop app for its note at the click, and sends it with the answer", async () => {
  const grant = { grant: {}, signature: "s" };
  const turnNote = vi.fn(async () => ({ grant }));
  vi.stubGlobal("gramHostedSite", { turnNote });
  const answerQuestion = vi.fn(async (..._sent: unknown[]) => ({}) as never);
  await renderInRouter(<OrchestratorQuestions workspaceId={WORKSPACE} threadId={ORCHESTRATOR} />, {
    api: { answerQuestion },
  });
  asked("Which client?");
  fireEvent.change(await screen.findByRole("textbox"), { target: { value: "The new one" } });
  fireEvent.click(screen.getByTestId("question-send"));
  await waitFor(() => expect(answerQuestion).toHaveBeenCalledTimes(1));
  expect(turnNote.mock.calls).toEqual([[ORCHESTRATOR]]);
  expect(answerQuestion.mock.calls[0]![1]).toEqual({ deviceGrant: grant });
});

it("draws the card in the chat once a question comes in", async () => {
  await renderInRouter(
    <LazyOrchestratorQuestions workspaceId={WORKSPACE} threadId={ORCHESTRATOR} />,
    { api: {} },
  );
  expect(card()).toBeNull();
  asked("Which database?");
  await waitFor(() => expect(card()?.textContent).toContain("Which database?"));
});

it("says a question waits when the card can't load, and draws it on another try", async () => {
  const loaded = await questionCards.preload();
  vi.spyOn(questionCards, "current").mockReturnValue(undefined);
  vi.spyOn(questionCards, "preload")
    .mockRejectedValueOnce(new Error("chunk gone"))
    .mockResolvedValueOnce(loaded);
  asked("Which database?");
  await renderInRouter(
    <LazyOrchestratorQuestions workspaceId={WORKSPACE} threadId={ORCHESTRATOR} />,
    { api: {} },
  );
  expect((await screen.findByRole("status")).textContent).toContain(
    "The orchestrator has a question for you",
  );
  expect(card()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(card()?.textContent).toContain("Which database?"));
});

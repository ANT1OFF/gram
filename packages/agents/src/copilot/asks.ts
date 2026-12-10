import type {
  PermissionMode,
  PlanAnswer,
  PlanRequest,
  QuestionAnswer,
  QuestionRequest,
  RequestId,
} from "@gram/contracts";
import type {
  ExitPlanModeRequest,
  ExitPlanModeResult,
  UserInputRequest,
  UserInputResponse,
} from "@microsoft/copilot-sdk";

/** The card for Copilot's `ask_user`: one question, its choices as options. */
export const questionOf = (id: RequestId, request: UserInputRequest): QuestionRequest => ({
  kind: "question",
  id,
  questions: [
    {
      question: request.question,
      header: "Copilot asks",
      options: (request.choices ?? []).map((label) => ({ label, description: "" })),
      multiSelect: false,
    },
  ],
});

/**
 * The runtime's answer for a person's: the chosen option, or the words they typed when the question
 * takes them. `undefined` when the answer has none, or free text the question doesn't take.
 */
export const userInputOf = (
  request: UserInputRequest,
  answer: QuestionAnswer,
): UserInputResponse | undefined => {
  const [given] = answer.answers[request.question] ?? [];
  if (given === undefined || given.trim() === "") return undefined;
  const chosen = (request.choices ?? []).includes(given);
  if (!chosen && request.allowFreeform === false) return undefined;
  return { answer: given, wasFreeform: !chosen };
};

/**
 * The card for Copilot's plan, asking to leave plan mode: the summary the model gives with this
 * request, then the session's plan file when it has one (which may be left from an earlier plan).
 */
export const planOf = (id: RequestId, request: ExitPlanModeRequest): PlanRequest => {
  const summary = request.summary.trim();
  const file = request.planContent?.trim() ?? "";
  return {
    kind: "plan",
    id,
    plan: file === "" || file === summary ? summary : `${summary}\n\n---\n\n${file}`,
  };
};

/**
 * The runtime's answer for a person's review of the plan. An approval always goes on
 * `interactive`, where every tool request still reaches Gram's cards, never `autopilot`, which
 * would carry on with no one asked.
 */
export const planResultOf = (
  request: ExitPlanModeRequest,
  answer: PlanAnswer,
): ExitPlanModeResult =>
  answer.decision === "approve"
    ? {
        approved: true,
        ...((request.actions ?? []).includes("interactive")
          ? { selectedAction: "interactive" }
          : (request.actions ?? []).includes("exit_only")
            ? { selectedAction: "exit_only" }
            : {}),
      }
    : {
        approved: false,
        feedback: answer.message ?? "The user rejected the plan. Stay in plan mode and revise it.",
      };

/** The mode Copilot runs `wanted` in: it has no `auto` or `dontAsk` in Gram, so those go on asking. */
export const copilotMode = (wanted: PermissionMode): PermissionMode =>
  wanted === "auto" || wanted === "dontAsk" ? "default" : wanted;

/**
 * The mode a thread goes on in once its plan is approved: the one the person picked, else Accept
 * edits as for Claude, in the mode Copilot runs it in.
 */
export const modeAfterPlan = (answer: PlanAnswer): PermissionMode =>
  copilotMode(answer.mode ?? "acceptEdits");

/** A plan nobody answered: the runtime stays in plan mode. */
export const PLAN_UNANSWERED: ExitPlanModeResult = {
  approved: false,
  feedback: "Nobody answered the plan. Stay in plan mode.",
};

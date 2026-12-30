import {
  commandSettings,
  type PendingRequest,
  revealHidden,
  shellCommandOf,
} from "@gram/contracts";
import {
  ASK_OPTION_DESCRIPTION_MAX_CHARS,
  ASK_OPTION_LABEL_MAX_CHARS,
  ASK_OPTIONS_MAX,
  ASK_QUESTION_MAX_CHARS,
  ASK_QUESTIONS_MAX,
} from "./ask-limits.ts";

/** The most of a plan `ask.opened` carries; a longer plan is cut and marked `planTruncated`. */
export const ASK_PLAN_MAX_CHARS = 50_000;

/** The most of an approval's command, and of its description or reason, `ask.opened` carries. */
export const ASK_COMMAND_MAX_CHARS = 10_000;
export const ASK_WORDS_MAX_CHARS = 1000;
const WARNING_CUT = "… This warning is cut. Read the rest in the thread.";

const said = (words: string | undefined, max: number): string | undefined => {
  const trimmed = words?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : revealHidden(trimmed).slice(0, max);
};

const textOf = (value: unknown, max: number) =>
  typeof value === "string" ? revealHidden(value).slice(0, max) : undefined;

/**
 * What a receiver shows of an approval that only the person's own computer can allow
 * (`ApprovalRequest.onDevice`): for that person alone, in the words its card has. What it would do is
 * under `device`, not in `command`, so a receiver that doesn't know these never offers a yes.
 */
export const deviceContent = (request: PendingRequest) => {
  if (request.kind !== "approval" || request.onDevice === undefined) return {};
  const { machine, name, person, place, requestId } = request.onDevice;
  const { apps, command, folder, path } = request.input;
  const target = textOf(command ?? path ?? apps, ASK_COMMAND_MAX_CHARS);
  const where = textOf(folder, ASK_WORDS_MAX_CHARS);
  return {
    title: `${request.displayName} on your ${machine}`,
    assignees: [{ kind: "person" as const, id: person }],
    device: {
      requestId,
      place,
      machine,
      ...(name === undefined ? {} : { name }),
      ...(target === undefined ? {} : { target }),
      ...(where === undefined ? {} : { folder: where }),
    },
  };
};

/**
 * What a receiver shows beside an approval so a person can decide it away from the thread: the
 * exact command where the call runs one, the model's own words for why it makes the call, and why
 * the call asks at all (the permission rule or mode that held it), and what the agent's runtime or
 * Gram warns of about it, which no model wrote: why no Allow is taken, the host or path it asks to
 * reach, and its warnings. Hidden characters are shown.
 */
export const approvalContent = (
  request: Extract<PendingRequest, { kind: "approval" }>,
): {
  readonly command?: string;
  readonly description?: string;
  readonly reason?: string;
  readonly warning?: string;
} => {
  const command =
    request.allowWithheld === undefined
      ? said(shellCommandOf(request), ASK_COMMAND_MAX_CHARS)
      : undefined;
  const description = said(request.description, ASK_WORDS_MAX_CHARS);
  const reason = said(request.decisionReason, ASK_WORDS_MAX_CHARS);
  const { network } = request.input;
  const warned = said(
    [
      ...(request.allowWithheld === undefined ? [] : [request.allowWithheld]),
      ...(typeof network === "string" && !request.toolName.startsWith("mcp__")
        ? [`It asks to reach ${network}.`]
        : []),
      ...(request.blockedPath === undefined
        ? []
        : [`Outside the workspace: ${request.blockedPath}.`]),
      ...(command === undefined ? [] : commandSettings(request.input)),
      ...(request.warnings ?? []),
    ].join(" "),
    Infinity,
  );
  const warning =
    warned !== undefined && warned.length > ASK_WORDS_MAX_CHARS
      ? `${warned.slice(0, ASK_WORDS_MAX_CHARS - WARNING_CUT.length)}${WARNING_CUT}`
      : warned;
  return {
    ...(command === undefined ? {} : { command }),
    ...(description === undefined ? {} : { description }),
    ...(reason === undefined ? {} : { reason }),
    ...(warning === undefined ? {} : { warning }),
  };
};

/**
 * What a receiver needs to show a question or a plan and answer it through `asks/answer`: the
 * questions with their choices, or the plan. An answer is keyed by each question's text and names
 * choices by their labels, so neither is ever cut: a question ask that doesn't fit whole is sent
 * without its questions, and a receiver sends the person to the thread. An approval carries what is decided (`approvalContent`).
 */
export const askContent = (
  request: PendingRequest,
): {
  readonly questions?: ReadonlyArray<unknown>;
  readonly plan?: string;
  readonly planTruncated?: true;
  readonly command?: string;
  readonly description?: string;
  readonly reason?: string;
  readonly warning?: string;
} => {
  if (request.kind === "approval") return approvalContent(request);
  if (request.kind === "plan") {
    return request.plan.length > ASK_PLAN_MAX_CHARS
      ? { plan: request.plan.slice(0, ASK_PLAN_MAX_CHARS), planTruncated: true }
      : { plan: request.plan };
  }
  if (request.kind !== "question") return {};
  const { questions } = request;
  const fits =
    questions.length > 0 &&
    questions.length <= ASK_QUESTIONS_MAX &&
    questions.every(
      (each) =>
        each.question.length > 0 &&
        each.question.length <= ASK_QUESTION_MAX_CHARS &&
        each.options.length <= ASK_OPTIONS_MAX &&
        each.options.every(
          (option) => option.label.length > 0 && option.label.length <= ASK_OPTION_LABEL_MAX_CHARS,
        ),
    );
  if (!fits) return {};
  return {
    questions: questions.map((each) => ({
      question: each.question,
      ...(each.header === "" ? {} : { header: each.header.slice(0, 200) }),
      options: each.options.map((option) => ({
        label: option.label,
        ...(option.description === ""
          ? {}
          : { description: option.description.slice(0, ASK_OPTION_DESCRIPTION_MAX_CHARS) }),
      })),
      multiSelect: each.multiSelect,
    })),
  };
};

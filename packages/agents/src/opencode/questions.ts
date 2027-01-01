import { RequestId, type QuestionAnswer, type QuestionRequest } from "@gram/contracts";
import type { OpenCodeForm, OpenCodeFormAnswer, OpenCodeFormField } from "./protocol.ts";

const askedBy = (field: OpenCodeFormField): string => field.description ?? field.title ?? field.key;

/**
 * A form as Gram's question card, or `undefined` for one the card can't draw: only the `question`
 * tool's are the agent asking the user something.
 */
export const questionOf = (form: OpenCodeForm): QuestionRequest | undefined => {
  if (form.kind !== "question" || form.fields.length === 0) return undefined;
  if (form.fields.some(({ type }) => type !== "string" && type !== "multiselect")) return undefined;
  return {
    kind: "question",
    id: RequestId.make(form.id),
    ...(form.callId === undefined ? {} : { toolUseId: form.callId }),
    questions: form.fields.map((field) => ({
      question: askedBy(field),
      header: field.title ?? "Question",
      multiSelect: field.type === "multiselect",
      options: field.options.map(({ label, description }) => ({
        label,
        description: description ?? "",
      })),
    })),
  };
};

/** The card's answers as the form takes them, or `undefined` when the user answered nothing. */
export const formAnswerOf = (
  form: OpenCodeForm,
  { answers }: QuestionAnswer,
): OpenCodeFormAnswer | undefined => {
  const given = form.fields.map((field) => ({
    field,
    values: (answers[askedBy(field)] ?? []).map(
      (answer) => field.options.find(({ label }) => label === answer)?.value ?? answer,
    ),
  }));
  if (given.every(({ values }) => values.length === 0)) return undefined;
  return Object.fromEntries(
    given.map(({ field, values }) => [
      field.key,
      field.type === "multiselect" ? values : values.join(", ") || "No answer",
    ]),
  );
};

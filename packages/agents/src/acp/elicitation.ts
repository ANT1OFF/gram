import type { Question, QuestionOption } from "@gram/contracts";
import * as Predicate from "effect/Predicate";

import { type Json, record, records, text } from "./json.ts";

/** An answer Gram sends back for a form: the agent's `CreateElicitationResponse`. */
export type ElicitationResponse =
  | { readonly action: "accept"; readonly content: Readonly<Record<string, FormValue>> }
  | { readonly action: "decline" }
  | { readonly action: "cancel" };

type FormValue = string | number | boolean | ReadonlyArray<string>;

/** An `elicitation/create` form as Gram's question card asks it, and how its answers read back. */
export interface ElicitationForm {
  readonly questions: ReadonlyArray<Question>;
  /** The response for the card's answers (keyed by question), or what is wrong with them. */
  read(
    answers: Readonly<Record<string, ReadonlyArray<string>>>,
  ): { readonly response: ElicitationResponse } | { readonly error: string };
}

interface Choice {
  readonly label: string;
  readonly value: string;
}

interface Field {
  readonly key: string;
  readonly type: "string" | "number" | "integer" | "boolean" | "array";
  readonly label: string;
  readonly detail: string | undefined;
  readonly choices: ReadonlyArray<Choice>;
  readonly required: boolean;
}

const FIELD_TYPES: ReadonlyArray<Field["type"]> = [
  "string",
  "number",
  "integer",
  "boolean",
  "array",
];

const isFieldType = (type: string | undefined): type is Field["type"] =>
  FIELD_TYPES.some((each) => each === type);

const HEADER_MAX = 40;

const LEAVE_BLANK: QuestionOption = {
  label: "Leave blank",
  description: "Send no answer to this one",
};

const YES_NO: ReadonlyArray<Choice> = [
  { label: "Yes", value: "true" },
  { label: "No", value: "false" },
];

const CONTINUE: QuestionOption = { label: "Continue", description: "Tell the agent to go on" };
const DECLINE: QuestionOption = { label: "Decline", description: "Tell the agent no" };

const choicesOf = (schema: Json): ReadonlyArray<Choice> | undefined => {
  const titled = Array.isArray(schema["oneOf"])
    ? schema["oneOf"]
    : Array.isArray(schema["anyOf"])
      ? schema["anyOf"]
      : undefined;
  if (titled !== undefined) {
    const choices = records(titled).flatMap((option): Array<Choice> => {
      const value = text(option["const"]);
      return value === undefined ? [] : [{ label: text(option["title"]) ?? value, value }];
    });
    return choices.length === titled.length ? choices : undefined;
  }
  if (!Array.isArray(schema["enum"])) return [];
  const names = Array.isArray(schema["enumNames"]) ? schema["enumNames"] : [];
  const values = schema["enum"].filter((value): value is string => typeof value === "string");
  if (values.length !== schema["enum"].length) return undefined;
  return values.map((value, i) => ({ label: text(names[i]) ?? value, value }));
};

const fieldOf = (key: string, schema: Json, required: boolean): Field | undefined => {
  const type = text(schema["type"]);
  if (!isFieldType(type)) return undefined;
  const choices =
    type === "boolean"
      ? YES_NO
      : type === "array"
        ? choicesOf(record(schema["items"]))
        : type === "string"
          ? choicesOf(schema)
          : [];
  if (choices === undefined || (type === "array" && choices.length === 0)) return undefined;
  const title = text(schema["title"])?.trim();
  const description = text(schema["description"])?.trim();
  return {
    key,
    type,
    label: title === undefined || title === "" ? key : title,
    detail: description === undefined || description === "" ? undefined : description,
    choices:
      new Set(choices.map((choice) => choice.label)).size === choices.length
        ? choices
        : choices.map((choice) => ({ label: choice.value, value: choice.value })),
    required,
  };
};

const valueOf = (
  field: Field,
  given: ReadonlyArray<string>,
): { readonly value: FormValue } | { readonly error: string } | undefined => {
  const answers = given.map((each) => each.trim()).filter((each) => each !== "");
  if (answers.length === 0 || (answers.length === 1 && answers[0] === LEAVE_BLANK.label))
    return field.required ? { error: `Answer “${field.label}”.` } : undefined;
  const chosen = (answer: string) =>
    field.choices.find((choice) => choice.label === answer || choice.value === answer)?.value;
  switch (field.type) {
    case "array": {
      const values = answers.map(chosen);
      return values.every((value) => value !== undefined)
        ? { value: values }
        : { error: `Pick from the choices for “${field.label}”.` };
    }
    case "boolean": {
      const value = chosen(answers[0]!) ?? answers[0]!.toLowerCase();
      return value === "true" || value === "false"
        ? { value: value === "true" }
        : { error: `Answer Yes or No to “${field.label}”.` };
    }
    case "number":
    case "integer": {
      const value = Number(answers[0]);
      if (!Number.isFinite(value)) return { error: `“${field.label}” takes a number.` };
      if (field.type === "integer" && !Number.isInteger(value))
        return { error: `“${field.label}” takes a whole number.` };
      return { value };
    }
    case "string": {
      if (field.choices.length === 0) return { value: answers[0]! };
      const value = chosen(answers[0]!);
      return value === undefined
        ? { error: `Pick one of the choices for “${field.label}”.` }
        : { value };
    }
  }
};

/**
 * A form `elicitation/create` as Gram's question card: one question per field, its choices for an
 * enum, a Yes and a No for a boolean, and free text otherwise; an optional field may be left blank.
 * A form with no fields asks to continue or decline. `undefined` for anything else: a URL request,
 * a form of a field type ACP leaves open, or one that isn't a form at all.
 */
export const elicitationForm = (params: Json): ElicitationForm | undefined => {
  if (params["mode"] !== "form") return undefined;
  if (!Predicate.isObject(params["requestedSchema"])) return undefined;
  const schema = record(params["requestedSchema"]);
  const message = text(params["message"])?.trim() ?? "";
  const required = new Set(
    (Array.isArray(schema["required"]) ? schema["required"] : []).filter(
      (key): key is string => typeof key === "string",
    ),
  );
  const properties = Object.entries(record(schema["properties"]));
  const fields: Array<Field> = [];
  for (const [key, value] of properties) {
    const field = fieldOf(key, record(value), required.has(key));
    if (field === undefined) return undefined;
    fields.push(field);
  }

  if (fields.length === 0) {
    const question = message === "" ? "The agent asks whether to go on." : message;
    return {
      questions: [
        { question, header: "Continue?", options: [CONTINUE, DECLINE], multiSelect: false },
      ],
      read: (answers) => {
        const answer = answers[question]?.[0]?.trim();
        if (answer === CONTINUE.label) return { response: { action: "accept", content: {} } };
        if (answer === DECLINE.label) return { response: { action: "decline" } };
        return { error: "Pick Continue or Decline." };
      },
    };
  }

  const asked = new Set<string>();
  const questions = fields.map((field, i): Question => {
    const own = field.detail ?? field.label;
    let question = i === 0 && message !== "" && message !== own ? `${message}\n\n${own}` : own;
    if (fields.length === 1 && message !== "" && field.detail === undefined) question = message;
    if (asked.has(question)) question = `${question} (${field.key})`;
    asked.add(question);
    const options = field.choices.map((choice): QuestionOption => ({
      label: choice.label,
      description: choice.label === choice.value ? "" : choice.value,
    }));
    return {
      question,
      header: field.label.slice(0, HEADER_MAX),
      options:
        field.required || options.some((option) => option.label === LEAVE_BLANK.label)
          ? options
          : [...options, LEAVE_BLANK],
      multiSelect: field.type === "array",
    };
  });

  return {
    questions,
    read: (answers) => {
      const content: Record<string, FormValue> = {};
      for (const [i, field] of fields.entries()) {
        const read = valueOf(field, answers[questions[i]!.question] ?? []);
        if (read === undefined) continue;
        if ("error" in read) return { error: read.error };
        content[field.key] = read.value;
      }
      return { response: { action: "accept", content } };
    },
  };
};

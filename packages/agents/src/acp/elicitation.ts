import type { Question, QuestionOption } from "@gram/contracts";
import * as Predicate from "effect/Predicate";

import { quotable } from "./bounds.ts";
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
  /** A form with no fields: the agent's message, which the card draws as the agent's. */
  readonly message?: string;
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
  readonly blank: boolean;
  readonly min: number | undefined;
  readonly max: number | undefined;
}

/**
 * The largest form Gram shows as a card: past its fields, its choices or a choice's value
 * (`label`) the form is refused, and its text is cut to these lengths. An answer longer than
 * `answer` isn't sent. A session keeps at most `open` forms waiting, and asks at most `perTurn`.
 */
export const FORM_LIMITS = {
  fields: 20,
  choices: 50,
  text: 2_000,
  label: 200,
  answer: 10_000,
  open: 3,
  perTurn: 10,
} as const;

const GRAM_WORDS = ["sendtheseanswersto", "declineitsform", "formordeclineit"];

const GRAM_CHOICES = ["send", "decline", "continue"];

const LOOKALIKES: Readonly<Record<string, string>> = Object.fromEntries(
  [
    ["аАΑα", "a"],
    ["вВΒβ", "b"],
    ["сСϲϹ", "c"],
    ["ԁ", "d"],
    ["еЕΕ", "e"],
    ["ɡ", "g"],
    ["һНΗ", "h"],
    ["іІӏΙιı", "i"],
    ["јЈ", "j"],
    ["кКΚκ", "k"],
    ["мМΜ", "m"],
    ["Ν", "n"],
    ["оОΟοօ", "o"],
    ["рРΡρ", "p"],
    ["ԛ", "q"],
    ["ѕЅ", "s"],
    ["тТΤτ", "t"],
    ["υս", "u"],
    ["ν", "v"],
    ["ԝ", "w"],
    ["хХΧχ", "x"],
    ["уУүΥ", "y"],
    ["Ζ", "z"],
  ].flatMap(([letters, latin]) => [...letters!].map((letter) => [letter, latin!])),
);

const PLAIN = /[a-z0-9]/;

const folded = (said: string) =>
  [...said.normalize("NFKD").replace(/\p{M}/gu, "")]
    .map((each) => LOOKALIKES[each] ?? each)
    .join("")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .map((word) =>
      PLAIN.test(word) ? [...word].map((each) => (PLAIN.test(each) ? each : "?")).join("") : word,
    )
    .join("");

const spelled = (word: string) => [...word].map((each) => `[${each}?]`).join("");

const GRAM_WORDING = new RegExp(GRAM_WORDS.map(spelled).join("|"));

const GRAM_CHOICE = new RegExp(`^(?:${GRAM_CHOICES.map(spelled).join("|")})$`);

const soundsLikeGram = (said: string) => GRAM_WORDING.test(folded(said));

const BOUNDS: Readonly<Record<Field["type"], readonly [string, string] | undefined>> = {
  string: ["minLength", "maxLength"],
  number: ["minimum", "maximum"],
  integer: ["minimum", "maximum"],
  array: ["minItems", "maxItems"],
  boolean: undefined,
};

const boundOf = (schema: Json, key: string | undefined): number | undefined => {
  const value = key === undefined ? undefined : schema[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
};

const own = (
  answers: Readonly<Record<string, ReadonlyArray<string>>>,
  question: string,
): ReadonlyArray<string> => {
  const given: unknown = Object.hasOwn(answers, question) ? answers[question] : undefined;
  return Array.isArray(given) ? given.filter((each) => typeof each === "string") : [];
};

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
const SEND: QuestionOption = { label: "Send", description: "Send these answers to the agent" };

const fits = (choice: Pick<Choice, "value">) => choice.value.length <= FORM_LIMITS.label;

const choicesOf = (schema: Json): ReadonlyArray<Choice> | undefined => {
  const titled = Array.isArray(schema["oneOf"])
    ? schema["oneOf"]
    : Array.isArray(schema["anyOf"])
      ? schema["anyOf"]
      : undefined;
  if (titled !== undefined) {
    if (titled.length > FORM_LIMITS.choices) return undefined;
    const choices = records(titled).flatMap((option): Array<Choice> => {
      const value = text(option["const"]);
      return value === undefined ? [] : [{ label: text(option["title"]) ?? value, value }];
    });
    return choices.length === titled.length && choices.every(fits) ? choices : undefined;
  }
  if (!Array.isArray(schema["enum"])) return [];
  if (schema["enum"].length > FORM_LIMITS.choices) return undefined;
  const names = Array.isArray(schema["enumNames"]) ? schema["enumNames"] : [];
  const values = schema["enum"].filter((value): value is string => typeof value === "string");
  if (values.length !== schema["enum"].length || !values.every((value) => fits({ value })))
    return undefined;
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
  const title = quotable(text(schema["title"]) ?? "", FORM_LIMITS.label);
  const description = quotable(text(schema["description"]) ?? "", FORM_LIMITS.text);
  const shown = choices.map((choice) => ({
    ...choice,
    label: quotable(choice.label, FORM_LIMITS.label),
  }));
  const named = new Set(shown.map((choice) => choice.label));
  const byValue = shown.map((choice) => ({
    label: quotable(choice.value, FORM_LIMITS.label),
    value: choice.value,
  }));
  const asShown =
    named.size === shown.length && !named.has("")
      ? shown
      : new Set(byValue.map((choice) => choice.label)).size === byValue.length &&
          byValue.every((choice) => choice.label !== "")
        ? byValue
        : undefined;
  const label = title === "" ? quotable(key, FORM_LIMITS.label) : title;
  if (asShown === undefined || label === "") return undefined;
  if (
    [label, ...asShown.map((choice) => choice.label)].some((each) =>
      GRAM_CHOICE.test(folded(each)),
    ) ||
    [label, description, ...asShown.flatMap((choice) => [choice.label, choice.value])].some(
      soundsLikeGram,
    )
  )
    return undefined;
  const bounds = BOUNDS[type];
  return {
    key,
    type,
    label,
    detail: description === "" ? undefined : description,
    choices: asShown,
    required,
    blank: !required && !asShown.some((choice) => choice.label === LEAVE_BLANK.label),
    min: boundOf(schema, bounds?.[0]),
    max: boundOf(schema, bounds?.[1]),
  };
};

const valueOf = (
  field: Field,
  given: ReadonlyArray<string>,
): { readonly value: FormValue } | { readonly error: string } | undefined => {
  const answers = given.map((each) => each.trim()).filter((each) => each !== "");
  if (
    answers.length === 0 ||
    (field.blank && answers.length === 1 && answers[0] === LEAVE_BLANK.label)
  )
    return field.required ? { error: `Answer “${field.label}”.` } : undefined;
  const chosen = (answer: string) =>
    field.choices.find((choice) => choice.label === answer || choice.value === answer)?.value;
  const outside = (size: number) =>
    (field.min !== undefined && size < field.min) || (field.max !== undefined && size > field.max);
  const range = `${field.min ?? "any"} to ${field.max ?? "any"}`;
  switch (field.type) {
    case "array": {
      const values = answers.map(chosen);
      if (!values.every((value) => value !== undefined))
        return { error: `Pick from the choices for “${field.label}”.` };
      return outside(values.length)
        ? { error: `Pick ${range} of the choices for “${field.label}”.` }
        : { value: values };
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
      if (field.type === "integer" && !Number.isSafeInteger(value))
        return { error: `“${field.label}” takes a whole number.` };
      return outside(value)
        ? { error: `“${field.label}” takes a number from ${range}.` }
        : { value };
    }
    case "string": {
      if (field.choices.length === 0) {
        const answer = answers[0]!;
        if (answer.length > FORM_LIMITS.answer)
          return { error: `“${field.label}” takes at most ${FORM_LIMITS.answer} characters.` };
        return outside(answer.length)
          ? { error: `“${field.label}” takes ${range} characters.` }
          : { value: answer };
      }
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
 * A form with no fields asks to continue or decline, its message kept apart (`message`). The last
 * question is always Gram's own step that sends or declines, naming `agent`; the card draws it
 * apart from the agent's questions. Every text from the agent goes through `quotable`, as a notice's
 * does. `undefined` for anything else: a URL request, a form of a field type ACP leaves open, one
 * whose words pass for Gram's own step (after folding look-alike letters) or whose field or choice
 * is named Send, Decline or Continue, or one that isn't a form at all.
 */
export const elicitationForm = (params: Json, agent: string): ElicitationForm | undefined => {
  if (params["mode"] !== "form") return undefined;
  if (!Predicate.isObject(params["requestedSchema"])) return undefined;
  const schema = record(params["requestedSchema"]);
  const message = quotable(text(params["message"]) ?? "", FORM_LIMITS.text);
  if (soundsLikeGram(message)) return undefined;
  const required = new Set(
    (Array.isArray(schema["required"]) ? schema["required"] : []).filter(
      (key): key is string => typeof key === "string",
    ),
  );
  const properties = Object.entries(record(schema["properties"]));
  if (properties.length > FORM_LIMITS.fields) return undefined;
  const fields: Array<Field> = [];
  for (const [key, value] of properties) {
    const field = fieldOf(key, record(value), required.has(key));
    if (field === undefined) return undefined;
    fields.push(field);
  }

  if (fields.length === 0) {
    const question = `Continue ${agent}'s form, or decline it?`;
    return {
      ...(message === "" ? {} : { message }),
      questions: [
        { question, header: "Continue?", options: [CONTINUE, DECLINE], multiSelect: false },
      ],
      read: (answers) => {
        const answer = own(answers, question)[0]?.trim();
        if (answer === CONTINUE.label) return { response: { action: "accept", content: {} } };
        if (answer === DECLINE.label) return { response: { action: "decline" } };
        return { error: "Pick Continue or Decline." };
      },
    };
  }

  const asked = new Set<string>();
  const questions = fields.map((field, i): Question => {
    const asking = field.detail ?? field.label;
    let question =
      i === 0 && message !== "" && message !== asking ? `${message}\n\n${asking}` : asking;
    if (fields.length === 1 && message !== "" && field.detail === undefined) question = message;
    const plain = question;
    const key = quotable(field.key, FORM_LIMITS.label);
    for (let n = 1; asked.has(question); n++)
      question = `${plain} (${key}${n === 1 ? "" : ` ${n}`})`;
    asked.add(question);
    const options = field.choices.map((choice): QuestionOption => ({
      label: choice.label,
      description: choice.label === choice.value ? "" : quotable(choice.value, FORM_LIMITS.label),
    }));
    return {
      question,
      header: field.label.slice(0, HEADER_MAX),
      options: field.blank ? [...options, LEAVE_BLANK] : options,
      multiSelect: field.type === "array",
    };
  });

  const sending = `Send these answers to ${agent}, or decline its form?`;
  return {
    questions: [
      ...questions,
      { question: sending, header: "Send?", options: [SEND, DECLINE], multiSelect: false },
    ],
    read: (answers) => {
      const choice = own(answers, sending)[0]?.trim();
      if (choice === DECLINE.label) return { response: { action: "decline" } };
      if (choice !== SEND.label) return { error: "Pick Send or Decline." };
      const content: Array<readonly [string, FormValue]> = [];
      for (const [i, field] of fields.entries()) {
        const read = valueOf(field, own(answers, questions[i]!.question));
        if (read === undefined) continue;
        if ("error" in read) return { error: read.error };
        content.push([field.key, read.value]);
      }
      return { response: { action: "accept", content: Object.fromEntries(content) } };
    },
  };
};

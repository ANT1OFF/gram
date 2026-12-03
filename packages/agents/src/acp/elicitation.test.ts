import { describe, expect, it } from "vitest";

import { elicitationForm, FORM_LIMITS } from "./elicitation.ts";

const form = (properties: Record<string, unknown>, required: ReadonlyArray<string> = []) =>
  elicitationForm(
    {
      sessionId: "s",
      mode: "form",
      message: "Fill this in",
      requestedSchema: { type: "object", properties, required },
    },
    "Agent",
  );

const answer = (
  built: NonNullable<ReturnType<typeof elicitationForm>>,
  values: ReadonlyArray<ReadonlyArray<string>>,
) =>
  built.read(
    Object.fromEntries(
      built.questions.map((q, i) =>
        i === built.questions.length - 1 ? [q.question, ["Send"]] : [q.question, values[i] ?? []],
      ),
    ),
  );

describe("ACP form elicitation", () => {
  it("holds answers to the bounds the form sets on numbers, text and choices", () => {
    const built = form(
      {
        count: { type: "integer", minimum: 1, maximum: 3 },
        name: { type: "string", minLength: 2, maxLength: 5 },
        tags: { type: "array", items: { enum: ["a", "b", "c"] }, minItems: 1, maxItems: 2 },
      },
      ["count", "name", "tags"],
    )!;
    expect(answer(built, [["4"], ["Ada"], ["a"]])).toEqual({
      error: "“count” takes a number from 1 to 3.",
    });
    expect(answer(built, [["2"], ["Adalovelace"], ["a"]])).toHaveProperty("error");
    expect(answer(built, [["2"], ["Ada"], ["a", "b", "c"]])).toHaveProperty("error");
    expect(answer(built, [["2.5"], ["Ada"], ["a"]])).toHaveProperty("error");
    expect(answer(built, [["3"], ["Ada"], ["a", "b"]])).toEqual({
      response: { action: "accept", content: { count: 3, name: "Ada", tags: ["a", "b"] } },
    });
  });

  it("refuses a form past the fields or choices a card shows, and cuts its text", () => {
    const fields = Object.fromEntries(
      Array.from({ length: FORM_LIMITS.fields + 1 }, (_, i) => [`f${i}`, { type: "string" }]),
    );
    expect(form(fields)).toBeUndefined();
    const choices = Array.from({ length: FORM_LIMITS.choices + 1 }, (_, i) => `c${i}`);
    expect(form({ pick: { type: "string", enum: choices } })).toBeUndefined();
    const long = form({ x: { type: "string", title: "t".repeat(5_000) } })!;
    expect(long.questions[0]!.header.length).toBeLessThanOrEqual(FORM_LIMITS.label);
    expect(answer(long, [["a".repeat(FORM_LIMITS.answer + 1)]])).toHaveProperty("error");
  });

  it("reads only the answers the card gave, never a key every object has", () => {
    const built = form({ constructor: { type: "string", title: "constructor" } }, ["constructor"])!;
    expect(answer(built, [])).toEqual({ error: "Answer “constructor”." });
  });

  it("sends a field named __proto__ as a field of its own", () => {
    const built = form(JSON.parse('{"__proto__": {"type": "string"}}'), ["__proto__"]);
    const read = answer(built!, [["x"]]);
    expect(JSON.parse(JSON.stringify(read))).toEqual(
      JSON.parse('{"response": {"action": "accept", "content": {"__proto__": "x"}}}'),
    );
  });

  it("takes a choice that is literally “Leave blank” as that choice", () => {
    const required = form({ pick: { type: "string", enum: ["Leave blank", "Other"] } }, ["pick"])!;
    expect(answer(required, [["Leave blank"]])).toEqual({
      response: { action: "accept", content: { pick: "Leave blank" } },
    });
    const optional = form({ pick: { type: "string", enum: ["Leave blank", "Other"] } })!;
    expect(optional.questions[0]!.options.map((each) => each.label)).toEqual([
      "Leave blank",
      "Other",
    ]);
    expect(answer(optional, [["Leave blank"]])).toEqual({
      response: { action: "accept", content: { pick: "Leave blank" } },
    });
  });

  it("lets the person decline a form with fields, and refuses a choice value past `label`", () => {
    const built = form({ name: { type: "string" } }, ["name"])!;
    const last = built.questions.at(-1)!;
    expect(last.options.map((each) => each.label)).toEqual(["Send", "Decline"]);
    expect(built.read({ [last.question]: ["Decline"] })).toEqual({
      response: { action: "decline" },
    });
    expect(built.read({ [last.question]: [] })).toHaveProperty("error");
    const long = "v".repeat(FORM_LIMITS.label + 1);
    expect(form({ pick: { type: "string", enum: [long] } })).toBeUndefined();
    expect(
      form({ pick: { type: "string", oneOf: [{ const: long, title: "Short" }] } }),
    ).toBeUndefined();
  });
});

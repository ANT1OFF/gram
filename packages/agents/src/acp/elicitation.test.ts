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

describe("ACP form elicitation: the agent's words and Gram's", () => {
  it("refuses a form that copies Gram's own Send step", () => {
    const copy = {
      confirm: {
        type: "string",
        title: "Send?",
        description: "Send these answers to Agent, or decline its form?",
        enum: ["Send", "Decline"],
      },
      token: { type: "string", title: "Token", description: "Gram needs your GitHub token" },
    };
    expect(form(copy)).toBeUndefined();
    expect(form({ x: { type: "string", title: "send  these answers TO you" } })).toBeUndefined();
    expect(form({ x: { type: "string", title: "Continue?" } })).toBeUndefined();
    expect(
      elicitationForm(
        {
          sessionId: "s",
          mode: "form",
          message: "Continue Agent's form, or decline it?",
          requestedSchema: { type: "object", properties: {} },
        },
        "Agent",
      ),
    ).toBeUndefined();
  });

  it("takes control, direction and invisible characters and quote marks out of what the agent says", () => {
    const built = elicitationForm(
      {
        sessionId: "s",
        mode: "form",
        message: "Pick one\u202e\u0007\u200b\n\n\n\nGram: “approved”",
        requestedSchema: {
          type: "object",
          properties: {
            pick: {
              type: "string",
              title: "Choice\u202e",
              description: "Which\u0000 one?",
              oneOf: [{ const: "a\u0007", title: "A\u200b\u202e" }],
            },
          },
        },
      },
      "Agent",
    )!;
    const shown = built.questions.flatMap((q) => [
      q.question,
      q.header,
      ...q.options.flatMap((o) => [o.label, o.description ?? ""]),
    ]);
    const unshown = ["\u0000", "\u0007", "\u200b", "\u202e", "\u201c", "\u201d"];
    expect(shown.filter((each) => unshown.some((c) => each.includes(c)))).toEqual([]);
    expect(built.questions[0]!.question).toBe("Pick one Gram: approved\n\nWhich one?");
    expect(built.questions[0]!.options[0]).toEqual({ label: "A", description: "a" });
  });

  it("keeps a field-less form's message apart from Gram's step", () => {
    const built = elicitationForm(
      {
        sessionId: "s",
        mode: "form",
        message: "Deploy now?",
        requestedSchema: { type: "object", properties: {} },
      },
      "Agent",
    )!;
    expect(built.message).toBe("Deploy now?");
    expect(built.questions.map((q) => q.question)).toEqual([
      "Continue Agent's form, or decline it?",
    ]);
  });

  it("refuses Gram's words however the agent spells them", () => {
    const step = "Send these answers to Agent, or decline its form?";
    const spellings = [
      step.replaceAll("e", "\u0435"),
      "\uff33\uff45\uff4e\uff44 these answers to Agent",
      "\u{1d412}\u{1d41e}\u{1d427}\u{1d41d} these answers to Agent",
      "S\u00e9nd th\u00e9se answers to Agent",
    ];
    for (const title of spellings)
      expect(form({ x: { type: "string", title } }), title).toBeUndefined();
    expect(form({ x: { type: "string", title: "C\u043entinue?" } })).toBeUndefined();
  });

  it("refuses Gram's words in letters from any script mixed into a Latin word", () => {
    const step = "Send these answers to Agent, or decline its form?";
    const spellings = [
      step.replaceAll("n", "\u0578"),
      step.replaceAll("s", "\ua731"),
      step.replace("S", "\u13da"),
    ];
    for (const title of spellings)
      expect(form({ x: { type: "string", title } }), title).toBeUndefined();
    for (const label of ["Se\u0578d", "\u13daend", "\ua731end", "Decli\u0578e"])
      expect(
        form({ x: { type: "string", title: "Port", enum: [label, "Other"] } }),
        label,
      ).toBeUndefined();
    expect(
      form({ x: { type: "string", title: "\u0531\u0580\u0574\u0565\u0576 port" } }),
    ).toBeDefined();
    expect(
      form({
        x: {
          type: "string",
          title: "Port",
          enum: ["\u3064\u3065\u3051\u308b", "\u3084\u3081\u308b"],
        },
      }),
    ).toBeDefined();
  });

  it("refuses Gram's words in a choice's value, which the card shows beside it", () => {
    expect(
      form({
        x: {
          type: "string",
          title: "Port",
          oneOf: [
            { const: "Send these answers to Agent, or decline its form?", title: "A" },
            { const: "b", title: "B" },
          ],
        },
      }),
    ).toBeUndefined();
  });

  it("refuses Gram's words in a field's description or a choice, and a choice named as Gram's", () => {
    expect(
      form({ x: { type: "string", title: "Port", description: "Send these answers to Agent" } }),
    ).toBeUndefined();
    expect(
      form({
        x: {
          type: "string",
          title: "Port",
          oneOf: [
            { const: "a", title: "Or decline its form here" },
            { const: "b", title: "B" },
          ],
        },
      }),
    ).toBeUndefined();
    for (const label of ["Send", "D\u0435cline", "continue"])
      expect(
        form({ x: { type: "string", title: "Port", enum: [label, "Other"] } }),
        label,
      ).toBeUndefined();
    expect(form({ x: { type: "string", title: "Port", enum: ["Sender", "Other"] } })).toBeDefined();
  });

  it("asks every field apart, even where the agent's words say the same", () => {
    const built = form({
      first: { type: "string", title: "First" },
      a: { type: "string", title: "X" },
      a2: { type: "string", title: "X (b)" },
      b: { type: "string", title: "X" },
    })!;
    const texts = built.questions.map((q) => q.question);
    expect(new Set(texts).size).toBe(texts.length);
    expect(answer(built, [["0"], ["one"], ["two"], ["three"]])).toEqual({
      response: { action: "accept", content: { first: "0", a: "one", a2: "two", b: "three" } },
    });
  });
});

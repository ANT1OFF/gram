import { describe, expect, it } from "vitest";
import { askQuestion, closeQuestion, markAnswerPending, parseQuestions } from "./questions.ts";
import {
  findStoredQuestions,
  OLDER_QUESTIONS_HEADING,
  QUESTIONS_VIEW_MAX_BYTES,
  readQuestionsEdit,
  renderQuestionsView,
  renderStoredQuestions,
  storedQuestionList,
  storedQuestionsOf,
  type StoredMemoryQuestions,
} from "./questions-doc.ts";

const today = "2026-11-21";

const storeOf = (...asks: string[]) => {
  let content: string | undefined;
  for (const question of asks) {
    const made = askQuestion(content, { question }, today);
    if (!made.ok) throw new Error(made.problem);
    content = made.content;
  }
  return storedQuestionsOf(content, "view");
};

const byId = (content: string) =>
  Object.fromEntries(parseQuestions(content).map((question) => [question.id, question]));

const bytes = (text: string) => new TextEncoder().encode(text).length;

const pad = (n: number) => String(n).padStart(2, "0");
/** A day a year holds, later for a later `n` (up to 336). */
const dateOf = (n: number) =>
  `2026-${pad(1 + Math.floor((n - 1) / 28))}-${pad(1 + ((n - 1) % 28))}`;

/** A long-lived workspace: `closed` answered questions with context and choices, then `open` open ones. */
const manyQuestions = (closed: number, open: number): StoredMemoryQuestions => {
  let content: string | undefined;
  const context = "Why it matters: ".padEnd(400, "x");
  for (let n = 1; n <= closed + open; n++) {
    const asked = askQuestion(
      content,
      {
        question: `Question number ${n}: which way should the build go?`,
        context,
        options: [
          { label: "One way", description: "The first way." },
          { label: "Another", description: "The second way." },
        ],
      },
      dateOf(n),
    );
    if (!asked.ok) throw new Error(asked.problem);
    content = asked.content;
    if (n <= closed) {
      const shut = closeQuestion(
        content,
        { id: `Q${n}`, answer: `Answer ${n}: the first way.`, how: "answered" },
        dateOf(n),
      );
      if (!shut.ok) throw new Error(shut.problem);
      content = shut.content;
    }
  }
  return storedQuestionsOf(content, "view");
};

describe("readQuestionsEdit", () => {
  it("reads an added entry as asked, and keeps the store's word on one the edit closed or reworded", () => {
    const stored = storeOf("Which installer ships?", "Who signs the build?");
    const closed = closeQuestion(
      renderStoredQuestions(stored),
      { id: "Q1", answer: "MSI.", how: "decided" },
      today,
    );
    if (!closed.ok) throw new Error(closed.problem);
    const edited = `${closed.content.replace("Who signs the build?", "Who signs the build, and where?")}\n## More questions\n\n- Is arm64 in scope?\n`;
    const reading = readQuestionsEdit(stored, edited);
    expect(reading).toMatchObject({ asked: ["Q3"], recorded: [] });
    const questions = byId(renderStoredQuestions(reading.stored));
    // The file is a view: closing or rewording an entry there changes nothing in the store.
    expect(questions.Q1).toMatchObject({ open: true, text: "Which installer ships?" });
    expect(questions.Q2).toMatchObject({ open: true, text: "Who signs the build?" });
    expect(questions.Q3).toMatchObject({
      open: true,
      text: "Is arm64 in scope?",
    });
  });

  it("keeps every question the edit took out, open or closed", () => {
    const stored = storeOf("Which installer ships?", "Who signs the build?");
    const closed = closeQuestion(
      renderStoredQuestions(stored),
      { id: "Q2", answer: "Release team.", how: "decided" },
      today,
    );
    if (!closed.ok) throw new Error(closed.problem);
    const reading = readQuestionsEdit(storedQuestionsOf(closed.content, "view"), "# Questions\n");
    expect(reading).toMatchObject({ asked: [], recorded: [] });
    expect(
      storedQuestionList(reading.stored).map((question) => [question.id, question.open]),
    ).toEqual([
      ["Q1", true],
      ["Q2", false],
    ]);
    expect(storedQuestionList(readQuestionsEdit(stored, undefined).stored)).toHaveLength(2);
  });

  it("keeps an answer on its way however the edit closes its entry", () => {
    const pending = markAnswerPending(renderStoredQuestions(storeOf("Which installer ships?")), {
      questionId: "Q1",
      question: "Which installer ships?",
      answer: "MSI.",
      key: "k-123456",
    });
    if (!pending.ok) throw new Error(pending.problem);
    const stored = storedQuestionsOf(pending.content, "view");
    const withdrawn = closeQuestion(
      pending.content,
      { id: "Q1", answer: "Not needed.", how: "withdrawn" },
      today,
    );
    if (!withdrawn.ok) throw new Error(withdrawn.problem);
    const kept = readQuestionsEdit(stored, withdrawn.content);
    expect(kept.asked).toEqual([]);
    expect(byId(renderStoredQuestions(kept.stored)).Q1).toMatchObject({
      open: true,
      pending: "k-123456",
    });

    // Closing it as answered through the file doesn't either: the answer's own close does that.
    const answered = readQuestionsEdit(
      stored,
      pending.content
        .replace("## Q1 · open", "## Q1 · answered")
        .replace("Delivery: pending k-123456\n", ""),
    );
    expect(byId(renderStoredQuestions(answered.stored)).Q1).toMatchObject({
      open: true,
      pending: "k-123456",
    });
  });

  it("gives an entry a new id when the one it names is another's", () => {
    const stored = storeOf("Which installer ships?");
    const edited = `${renderStoredQuestions(stored)}\n## Q1 · open\nA second question under the same id?\n`;
    const reading = readQuestionsEdit(stored, edited);
    expect(reading.asked).toEqual(["Q2"]);
    expect(byId(renderStoredQuestions(reading.stored)).Q2?.text).toBe(
      "A second question under the same id?",
    );
  });

  it("can't reopen, resurrect or drop a question through the file", () => {
    const stored = manyQuestions(40, 1);
    const view = renderQuestionsView(stored, 8 * 1024);
    // A dream rewrites the view: reopens a closed entry it shows, asks again one it doesn't show,
    // in its old words under a new id, and drops the rest.
    const reopened = view.replace(/## Q40 · answered[^\n]*/, "## Q40 · open · 2026-12-13");
    expect(reopened).toContain("## Q40 · open");
    const edited = `${reopened.replace(/## Q41 · open[^]*?(?=\n## )/, "")}\n## Q99 · open · 2026-12-13\nQuestion number 3: which way should the build go?\n`;
    expect(edited).not.toContain("## Q41");
    const reading = readQuestionsEdit(stored, edited);
    expect(reading.asked).toEqual([]);
    expect(storedQuestionList(reading.stored)).toEqual(storedQuestionList(stored));
  });

  it("asks a new question a dream adds under an id the file no longer shows", () => {
    const stored = manyQuestions(40, 1);
    const view = renderQuestionsView(stored, 8 * 1024);
    expect(view).not.toContain("## Q2 ·");
    const reading = readQuestionsEdit(
      stored,
      `${view}\n## Q2 · open · 2026-12-13\nThe sessions disagree on the runner: which holds?\n`,
    );
    expect(reading.asked).toEqual(["Q42"]);
    const questions = byId(renderStoredQuestions(reading.stored));
    expect(questions.Q2).toMatchObject({ open: false, answer: "Answer 2: the first way." });
    expect(questions.Q42).toMatchObject({
      open: true,
      text: "The sessions disagree on the runner: which holds?",
    });
  });
});

describe("renderQuestionsView", () => {
  it("is the whole file while it fits", () => {
    const stored = storeOf("Which installer ships?", "Who signs the build?");
    expect(renderQuestionsView(stored)).toBe(renderStoredQuestions(stored));
  });

  it("fits the cap with every open question in full and the newest closed ones", () => {
    const stored = manyQuestions(300, 12);
    expect(bytes(renderStoredQuestions(stored))).toBeGreaterThan(4 * QUESTIONS_VIEW_MAX_BYTES);
    const view = renderQuestionsView(stored);
    expect(bytes(view)).toBeLessThanOrEqual(QUESTIONS_VIEW_MAX_BYTES);
    const shown = byId(view);
    for (let n = 301; n <= 312; n++) {
      expect(shown[`Q${n}`]).toMatchObject({
        open: true,
        options: [{ label: "One way" }, { label: "Another" }],
      });
      expect(shown[`Q${n}`]?.detail).toContain("Why it matters");
    }
    const closed = parseQuestions(view).filter((question) => !question.open);
    expect(closed.length).toBeGreaterThan(5);
    // Newest first, each entry whole: a closed one shown carries its answer.
    const dates = closed.map((question) => question.date ?? "");
    expect(dates).toEqual(dates.toSorted().toReversed());
    for (const question of closed) expect(question.answer).toMatch(/^Answer \d+/);
    expect(view).toContain(OLDER_QUESTIONS_HEADING);
    expect(view).toContain(`Gram keeps ${300 - closed.length} older closed questions`);
    // Read back, the note is no question, and isn't kept as the file's own text.
    expect(parseQuestions(view)).toHaveLength(12 + closed.length);
    expect(storedQuestionsOf(view, "").loose).toEqual([]);
  });

  it("shortens the open questions rather than drop one when they alone don't fit", () => {
    const stored = manyQuestions(5, 60);
    const view = renderQuestionsView(stored, 8 * 1024);
    expect(bytes(view)).toBeLessThanOrEqual(8 * 1024);
    const open = parseQuestions(view).filter((question) => question.open);
    expect(open.map((question) => question.id)).toEqual(
      Array.from({ length: 60 }, (_, index) => `Q${index + 6}`),
    );
    expect(open[0]).toMatchObject({ text: expect.stringContaining("Question number 6") });
    expect(view).toContain("Open questions are shortened here");
  });
});

describe("findStoredQuestions", () => {
  it("finds an old question by its id or its words, past what the file shows", () => {
    const stored = manyQuestions(300, 1);
    expect(renderQuestionsView(stored)).not.toContain("## Q7 ·");
    const one = findStoredQuestions(stored, "q7");
    expect(one).toMatchObject({ found: 1, ids: ["Q7"] });
    expect(byId(one.content).Q7).toMatchObject({
      open: false,
      answer: "Answer 7: the first way.",
    });
    expect(findStoredQuestions(stored, "Answer 12").ids).toEqual(["Q12"]);
    const many = findStoredQuestions(stored, "which way build");
    expect(many.found).toBe(301);
    expect(many.ids).toHaveLength(10);
    expect(findStoredQuestions(stored, "nothing like this").found).toBe(0);
  });
});

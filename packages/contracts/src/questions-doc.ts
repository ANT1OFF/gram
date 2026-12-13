import * as Schema from "effect/Schema";
import {
  QUESTION_ID,
  QuestionChoice,
  questionsFileParts,
  type MemoryQuestion,
} from "./questions.ts";

const { parse, withIds, render, renderEntry, nextId } = questionsFileParts;

const sameText = (a: string, b: string): boolean =>
  a.replaceAll(/\s+/g, " ").trim().toLowerCase() === b.replaceAll(/\s+/g, " ").trim().toLowerCase();

type Draft = ReturnType<typeof withIds>[number];

const StoredQuestion = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  open: Schema.Boolean,
  closedAs: Schema.optionalKey(Schema.String),
  date: Schema.optionalKey(Schema.String),
  options: Schema.optionalKey(Schema.Array(QuestionChoice)),
  multiSelect: Schema.optionalKey(Schema.Boolean),
  recommended: Schema.optionalKey(Schema.String),
  mock: Schema.optionalKey(Schema.String),
  refs: Schema.optionalKey(Schema.Array(Schema.String)),
  answer: Schema.optionalKey(Schema.String),
  pending: Schema.optionalKey(Schema.String),
});

/**
 * An orchestrator's questions as the server keeps them, beside its workers' questions: the record,
 * every question ever asked, open and closed. `questions.md` is a bounded view written from it
 * (`renderQuestionsView`). `view` is the revision of the file as last written (`""` for none, or
 * `QUESTIONS_VIEW_STALE` when the last write didn't land), so an edit made to the file since is
 * told from the server's own writes.
 */
export const StoredMemoryQuestions = Schema.Struct({
  preamble: Schema.String,
  entries: Schema.Array(
    Schema.Struct({
      question: StoredQuestion,
      source: Schema.Array(Schema.String),
    }),
  ),
  loose: Schema.Array(Schema.Array(Schema.String)),
  view: Schema.String,
});
export type StoredMemoryQuestions = typeof StoredMemoryQuestions.Type;

type StoredEntry = StoredMemoryQuestions["entries"][number];

const storedEntry = ({ question, source }: Draft): StoredEntry => {
  const { detail: _detail, ...rest } = question;
  const kept = Object.entries(rest).filter(([, value]) => value !== undefined);
  return {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the draft question less its detail and its undefined fields
    question: Object.fromEntries(kept) as StoredEntry["question"],
    source,
  };
};

const draftOf = ({ question, source }: StoredEntry): Draft => ({
  question: { detail: undefined, ...question },
  source,
});

/** `view` when the file wasn't written from the store as it stands: the next settle writes it. */
export const QUESTIONS_VIEW_STALE = "stale";

/** The heading of the note that ends the file when it can't hold every question. */
export const OLDER_QUESTIONS_HEADING = "## Older questions";

const isOlderNote = (lines: readonly string[]): boolean =>
  lines.find((line) => line.trim() !== "")?.trim() === OLDER_QUESTIONS_HEADING;

/** `questions.md` as the store keeps it, every entry given an id; `view` is its revision. */
export const storedQuestionsOf = (
  content: string | undefined,
  view: string,
): StoredMemoryQuestions => {
  const file = parse(content ?? "");
  const entries = withIds(file.entries).map(storedEntry);
  const loose = file.loose.filter((lines) => !isOlderNote(lines));
  return { preamble: file.preamble, entries, loose, view };
};

/**
 * Every question the store holds as one text, in the file's shape: its text, then the open
 * questions, then the closed ones. What the question edits (`askQuestion`, `closeQuestion`, …) are
 * made on. It has no cap, so it is never written to memory whole: the file is `renderQuestionsView`.
 */
export const renderStoredQuestions = (stored: StoredMemoryQuestions): string =>
  render({ ...stored, entries: [] }, stored.entries.map(draftOf));

/** The questions the store holds, as `parseQuestions` reads them from the file it writes. */
export const storedQuestionList = (stored: StoredMemoryQuestions): MemoryQuestion[] =>
  stored.entries.map((entry) => draftOf(entry).question);

/**
 * The most `questions.md` is written as: under memory's cap for one file (32 KB) with room for
 * scrubbing, so the file always fits however many questions a workspace has had.
 */
export const QUESTIONS_VIEW_MAX_BYTES = 24 * 1024;

const PREAMBLE_MAX_BYTES = 2 * 1024;
const NOTE_MAX_BYTES = 600;
const OPEN_TEXT_CLIPPED_TO = 80;

const encoder = new TextEncoder();
const bytesOf = (text: string): number => encoder.encode(text).length;

const clipBytes = (text: string, max: number): string => {
  if (bytesOf(text) <= max) return text;
  const lines = text.split("\n");
  const kept: string[] = [];
  let used = 0;
  for (const line of lines) {
    const size = bytesOf(line) + 1;
    if (used + size > max - 4) break;
    kept.push(line);
    used += size;
  }
  return `${kept.join("\n")}\n…`;
};

const idNumber = (id: string): number => {
  const match = /(\d+)$/.exec(id);
  return match === null ? 0 : Number(match[1]);
};

const newestFirst = (a: Draft, b: Draft): number => {
  const byDate = (b.question.date ?? "").localeCompare(a.question.date ?? "");
  return byDate !== 0 ? byDate : idNumber(b.question.id) - idNumber(a.question.id);
};

const bare = (draft: Draft, clip?: number): Draft => {
  const { id, text, date } = draft.question;
  const short = clip === undefined || text.length <= clip ? text : `${text.slice(0, clip - 1)}…`;
  return {
    question: {
      id,
      text: short,
      detail: undefined,
      open: true,
      ...(date === undefined ? {} : { date }),
    },
    source: [],
  };
};

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/**
 * `questions.md` as the store writes it: never more than `maxBytes`, and never cut inside an entry.
 * Every open question, in full; when they don't all fit, every one of them on two lines (id, date
 * and the question), and only past a couple of hundred open questions are some left to the Inbox.
 * Then the newest closed questions while there is room, and a closing note saying how many older
 * ones the store keeps and how an agent reads one (`findStoredQuestions`).
 */
export const renderQuestionsView = (
  stored: StoredMemoryQuestions,
  maxBytes: number = QUESTIONS_VIEW_MAX_BYTES,
): string => {
  const drafts = stored.entries.map(draftOf);
  const open = drafts.filter((draft) => draft.question.open);
  const closed = drafts.filter((draft) => !draft.question.open).toSorted(newestFirst);
  const preamble = clipBytes(
    render({ preamble: stored.preamble, entries: [], loose: [] }, []).trimEnd(),
    PREAMBLE_MAX_BYTES,
  );
  const budget = maxBytes - NOTE_MAX_BYTES;
  let used = bytesOf(preamble) + 1;
  const fits = (blocks: readonly string[], from: number) =>
    blocks.reduce((sum, block) => sum + bytesOf(block) + 2, from) <= budget;

  const shapes = [
    open.map(renderEntry),
    open.map((draft) => renderEntry(bare(draft))),
    open.map((draft) => renderEntry(bare(draft, OPEN_TEXT_CLIPPED_TO))),
  ];
  const whole = shapes.findIndex((blocks) => fits(blocks, used));
  const openBlocks: string[] = [];
  for (const block of whole === -1 ? shapes[2]! : shapes[whole]!) {
    if (!fits([block], used)) break;
    openBlocks.push(block);
    used += bytesOf(block) + 2;
  }
  const looseBlocks: string[] = [];
  for (const lines of stored.loose) {
    const text = lines.join("\n").trim();
    if (text === "" || !fits([text], used)) continue;
    looseBlocks.push(text);
    used += bytesOf(text) + 2;
  }
  const closedBlocks: string[] = [];
  for (const draft of closed) {
    const block = renderEntry(draft);
    if (!fits([block], used)) break;
    closedBlocks.push(block);
    used += bytesOf(block) + 2;
  }

  const unshownOpen = open.length - openBlocks.length;
  const olderClosed = closed.length - closedBlocks.length;
  const said: string[] = [];
  if (whole !== 0 && open.length > 0) {
    said.push(
      "Open questions are shortened here to fit; the Inbox shows each in full." +
        (unshownOpen > 0
          ? ` ${plural(unshownOpen, "more open question is", "more open questions are")} only in the Inbox.`
          : ""),
    );
  }
  if (olderClosed > 0) {
    said.push(
      `Gram keeps ${plural(olderClosed, "older closed question", "older closed questions")} that ${olderClosed === 1 ? "doesn't" : "don't"} fit in this file.`,
    );
  }
  if (said.length > 0) {
    said.push(
      "An agent reads one with `memory_read` of questions.md and `question`: its id, or words from it. `ask_user` with its id reopens one.",
    );
  }
  const note = said.length === 0 ? [] : [`${OLDER_QUESTIONS_HEADING}\n\n${said.join(" ")}`];
  const blocks = [preamble, ...openBlocks, ...closedBlocks, ...note, ...looseBlocks];
  return `${blocks.join("\n\n")}\n`;
};

/** How many entries `findStoredQuestions` gives back at most. */
export const QUESTIONS_FOUND_MAX = 10;

const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1);

/**
 * The store's questions an agent asks for: the one with an id, or those whose words, context,
 * choices or answer hold every word of `query`, newest first. Reads past what the file has room for.
 */
export const findStoredQuestions = (
  stored: StoredMemoryQuestions,
  query: string,
  max: number = QUESTIONS_FOUND_MAX,
): { readonly content: string; readonly found: number; readonly ids: readonly string[] } => {
  const asked = query.trim();
  const drafts = stored.entries.map(draftOf);
  let matched: Draft[];
  if (QUESTION_ID.test(asked)) {
    matched = drafts.filter((draft) => draft.question.id.toLowerCase() === asked.toLowerCase());
  } else {
    const words = wordsOf(asked);
    matched =
      words.length === 0
        ? []
        : drafts.filter((draft) => {
            const { question, source } = draft;
            const said = new Set(
              wordsOf(
                [
                  question.id,
                  question.text,
                  ...source,
                  question.answer ?? "",
                  ...(question.options ?? []).flatMap((option) => [
                    option.label,
                    option.description ?? "",
                  ]),
                ].join(" "),
              ),
            );
            return words.every((word) => said.has(word));
          });
  }
  const shown = matched.toSorted(newestFirst).slice(0, max);
  return {
    content: shown.map(renderEntry).join("\n\n"),
    found: matched.length,
    ids: shown.map((draft) => draft.question.id),
  };
};

/** What an edit to the file came to once the store read it. */
export interface QuestionsFileReading {
  /** The store with the edit read in. */
  readonly stored: StoredMemoryQuestions;
  /** New questions the edit added that are open, asked now. */
  readonly asked: readonly string[];
  /** New questions the edit added already closed, kept as they are. */
  readonly recorded: readonly string[];
}

const keyOf = (id: string): string => id.toLowerCase();

/**
 * An edit made to `questions.md` outside the server's own writes (by a dream, a person, or a
 * restored memory version), read against the store. The file is a view of the store, so the edit
 * changes no question the store has: one it closes, opens again, rewords or takes out stays as the
 * store has it, and an entry that reads like one the store has, whatever its id, is that one. Only
 * a question it adds is taken: asked when open, kept as it is when closed, with an id no other entry
 * has (the one it gives when free, else the next). An open entry under a closed question's id with
 * other words is such a question, since an id hidden from the file can be given again.
 */
export const readQuestionsEdit = (
  stored: StoredMemoryQuestions,
  content: string | undefined,
): QuestionsFileReading => {
  const file = parse(content ?? "");
  const known = new Map(stored.entries.map((entry) => [keyOf(entry.question.id), entry]));
  const entries: StoredEntry[] = [...stored.entries];
  const claimed = new Set<string>();
  const ids: { id: string }[] = stored.entries.map((entry) => ({ id: entry.question.id }));
  const sameWords = (entry: { readonly question: { readonly text: string } }) =>
    entries.find((each) => sameText(each.question.text, entry.question.text));
  const rest = file.entries.filter((entry) => {
    const same = sameWords(entry);
    if (same === undefined) return true;
    claimed.add(keyOf(same.question.id));
    return false;
  });
  const asked: string[] = [];
  const recorded: string[] = [];
  for (const entry of rest) {
    const given = entry.question.id;
    const key = given === undefined ? undefined : keyOf(given);
    const before = key === undefined || claimed.has(key) ? undefined : known.get(key);
    if (before !== undefined) {
      claimed.add(key!);
      if (before.question.open || !entry.question.open) continue;
    }
    if (sameWords(entry) !== undefined) continue;
    const free = given !== undefined && !ids.some((each) => keyOf(each.id) === key);
    const id = free ? given : nextId(ids);
    ids.push({ id });
    const { pending: _pending, ...question } = entry.question;
    entries.push(
      storedEntry({
        question: { ...question, id, ...(question.open ? { answer: undefined } : {}) },
        source: entry.source,
      }),
    );
    (entry.question.open ? asked : recorded).push(id);
  }
  return { stored: { ...stored, entries }, asked, recorded };
};

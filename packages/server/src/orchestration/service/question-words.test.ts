import type { ThreadId } from "@gram/contracts";
import { expect, it } from "vitest";
import { NOBODY_KNOWN, ofOwn, ofPerson, ofThread } from "../../persistence/words-sources.ts";
import type { StoredWorkerQuestion } from "../outbox.ts";
import { publicQuestion } from "../worker-questions.ts";
import { sourcesOfAnswer, withClosedFor, withClosedIn } from "./question-words.ts";

const lead = "lead" as ThreadId;
const question = (closedIn?: StoredWorkerQuestion["closedIn"]) =>
  ({
    id: "WQ1",
    threadId: "worker",
    ...(closedIn === undefined ? {} : { closedIn }),
  }) as unknown as StoredWorkerQuestion;

it("a changed answer forgets whose words closed the question before", () => {
  const bos = question({ wordsBy: "bo" });
  expect(withClosedIn(bos, undefined)).not.toHaveProperty("closedIn");
  expect(withClosedFor(bos, {})).not.toHaveProperty("closedIn");
  expect(withClosedFor(bos, { person: "ada" })).toMatchObject({ closedIn: { wordsBy: "ada" } });
  expect(withClosedFor(bos, undefined, lead)).toMatchObject({ closedIn: { wordsOf: lead } });
});

it.each([
  [{ wordsBy: "bo" }, ofPerson("bo")],
  [{ wordsOf: lead }, ofOwn(lead)],
  [undefined, NOBODY_KNOWN],
])("a closed question holds its worker's words and those of %o", (closedIn, source) => {
  expect(sourcesOfAnswer(question(closedIn))).toEqual([ofThread("worker"), source]);
});

it("doesn't show surfaces whose words closed it", () => {
  expect(publicQuestion(question({ wordsBy: "bo" }))).not.toHaveProperty("closedIn");
});

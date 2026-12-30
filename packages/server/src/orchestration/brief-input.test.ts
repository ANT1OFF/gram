import type { ThreadId } from "@gram/contracts";
import { expect, it } from "vitest";
import { ofOwn, ofPerson, ofThread } from "../persistence/words-sources.ts";
import { briefInput } from "./brief-input.ts";

const lead = { id: "lead" as ThreadId, title: "Lead" };
const old = "old" as ThreadId;

it("carries its agent's own words beside an earlier orchestrator's, and whoever else's", () => {
  const writers = [ofOwn(old), ofOwn(lead.id), ofPerson("bo")];
  const words = { own: { of: lead.id }, copied: [ofThread("t-card")] };
  expect(briefInput({ brief: "Do it." }, lead, undefined, writers, words)).toMatchObject({
    ownWords: [{ of: lead.id }, { of: old }],
    wordsBy: ["bo"],
    wordsFrom: ["t-card"],
  });
});

it("isn't its agent's own where nothing says so, whatever a text in it is", () => {
  const { ownWords } = briefInput({ brief: "Do it." }, lead, undefined, [ofOwn(lead.id)]);
  expect(ownWords).toBeUndefined();
});
